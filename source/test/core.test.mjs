import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomBytes, webcrypto } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import locale from '../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js';
import { PrinterState } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/state.js';
import { LanPrinterSession as PrinterSession } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';
import { Registry } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/registry.js';
import { Controller } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/controller.js';
import { ConfigStore, inspectorKey, normalizePrinter } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/config.js';
import { actions, legacyActions, displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';
import { uuid } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/host.js';
import { diagnostics } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/diagnostics.js';
import { fakeMqtt, flush, frame, printer } from './helpers.mjs';

test('full/delta merges keep missing values, ignore malformed fields and preserve actual zero', () => {
  const state = new PrinterState('SIMULATOR001');
  assert.equal(state.merge(frame, 1000), true);
  assert.equal(state.snapshot().eta, 1000 + 85 * 60_000);
  state.merge({ print: { mc_percent: 68, mc_remaining_time: 85 } }, 60000);
  assert.equal(state.snapshot().eta, 1000 + 85 * 60_000);
  state.merge({ print: { mc_percent: 0, mc_remaining_time: '0', layer_num: 0, nozzle_target_temper: 0,
    chamber_temper: null, bed_temper: false, total_layer_num: '', nozzle_temper: {} } }, 62000);
  const view = state.snapshot();
  assert.equal(view.progress, 0);
  assert.equal(view.minutes, 0);
  assert.equal(view.eta, 62000);
  assert.equal(view.layer, 0);
  assert.equal(view.nozzle, 219.6);
  assert.equal(view.nozzleTarget, 0);
  assert.equal(view.bed, 59.6);
  assert.equal(view.chamber, 36);
  assert.equal(view.totalLayers, 210);
  assert.equal(state.merge({ info: {} }, 123), false);
  assert.equal(state.merge({ print: [] }, 123), false);
});

test('dual nozzle and chamber fallbacks track packed zero, switching and sparse updates', () => {
  const h2 = new PrinterState('094SIMULATOR001');
  const packed = (target, value) => target * 65536 + value;
  h2.merge({ print: { nozzle_temper: 20, ctc: { info: { temp: packed(50, 0) } },
    extruder: { state: 16, info: [{ id: 1, temp: packed(220, 205) }, { id: 0, temp: packed(0, 0) }] } } }, 1);
  assert.equal(h2.snapshot().nozzle, 205);
  assert.equal(h2.snapshot().chamber, 0);
  h2.merge({ print: { extruder: { state: 0 }, device: { ctc: { info: { temp: packed(50, 38) } } } } }, 2);
  assert.equal(h2.snapshot().nozzle, 0);
  assert.equal(h2.snapshot().nozzleTarget, 0);
  assert.equal(h2.snapshot().chamber, 38);
  h2.merge({ print: { nozzle_temper: 90, extruder: { info: [{ id: 1, temp: packed(240, 215) }] } } }, 3);
  assert.equal(h2.snapshot().nozzle, 0);
  h2.merge({ print: { extruder: { state: 16 } } }, 4);
  assert.equal(h2.snapshot().nozzle, 215);
  assert.equal(h2.snapshot().nozzleTarget, 240);
  const unknown = new PrinterState('SOMESERIAL');
  unknown.merge({ print: { nozzle_temper: 90, cooling_fan_speed: '15' } }, 5);
  assert.equal(unknown.snapshot().fan, 100);
  assert.equal(unknown.snapshot().chamber, undefined);
  unknown.merge({ print: { fan_gear: 0xff0000, cooling_fan_speed: 15,
    extruder: { state: 16, info: [{ id: 0, temp: packed(100, 99) }, { id: 1 }] } } }, 6);
  assert.equal(unknown.snapshot().fan, 0);
  assert.equal(unknown.snapshot().nozzle, null);
});

test('session only subscribes to the serial report topic and publishes pushall at the audited cadence', async () => {
  const mock = fakeMqtt();
  const session = new PrinterSession(printer(), mock);
  session.start();
  const first = mock.clients[0];
  assert.equal(session.view().link, 'connecting');
  const { protocol, port, username, keepalive, rejectUnauthorized } = first.options;
  assert.deepEqual({ protocol, port, username, keepalive, rejectUnauthorized },
    { protocol: 'mqtts', port: 8883, username: 'bblp', keepalive: 10, rejectUnauthorized: false });
  first.online();
  assert.equal(first.subscribeQos, 0);
  mock.clock.advance(1999);
  assert.equal(first.sent.length, 0);
  mock.clock.advance(1);
  assert.deepEqual(first.sent[0], { topic: 'device/SIMULATOR001/request',
    payload: { pushing: { sequence_id: '1', command: 'pushall', version: 1, push_target: 1 } },
    flags: { qos: 0, retain: false } });
  first.message('{invalid');
  first.message(frame, 'device/SOMEOTHER/report');
  first.message(frame, first.report, true);
  assert.equal(session.view().freshness, 'waiting');
  mock.clock.advance(10000);
  assert.equal(first.sent.length, 2);
  first.message(frame);
  mock.clock.advance(10000);
  first.emit('packetreceive', { cmd: 'pingresp' });
  mock.clock.advance(10000);
  first.emit('packetreceive', { cmd: 'pingresp' });
  mock.clock.advance(10000);
  assert.equal(first.sent.length, 3);
  assert.equal(session.view().progress, 68);
  await session.stop();
  assert.equal(mock.clock.timers.size, 0);
  assert.equal(first.ended, true);
});

test('ping responses preserve online link while print data ages into stale; a silent transport goes offline', async () => {
  const mock = fakeMqtt();
  const session = new PrinterSession(printer(), mock);
  session.start();
  const [client] = mock.clients;
  client.online();
  client.message(frame);
  for (let i = 0; i < 6; i += 1) {
    mock.clock.advance(10000);
    client.emit('packetreceive', { cmd: 'pingresp' });
    client.message({ info: { seen: true } });
  }
  assert.equal(session.view().link, 'online');
  assert.equal(session.view().freshness, 'stale');
  assert.equal(session.view().progress, 68);
  mock.clock.advance(23000);
  assert.deepEqual(session.view(), { link: 'offline' });
  await flush();
  mock.clock.advance(17000);
  const second = mock.clients[1];
  assert.ok(second);
  second.online();
  mock.clock.advance(500);
  assert.equal(session.view().freshness, 'waiting');
  assert.equal(session.view().progress, undefined);
  second.message({ print: { mc_percent: 0 } });
  assert.equal(session.view().progress, 0);
  await session.stop();
});

test('pause, print failure, and finish transition yield a single completion alert', async () => {
  const mock = fakeMqtt();
  const session = new PrinterSession(printer(), mock);
  let finished = 0;
  session.on('finished', () => finished++);
  session.start();
  const [client] = mock.clients;
  client.online();
  client.message({ print: { gcode_state: 'FINISH' } });
  assert.equal(finished, 0);
  client.message(frame);
  client.message({ print: { gcode_state: 'PAUSE' } });
  assert.equal(session.view().phase, 'paused');
  client.message({ print: { print_error: 0x02004000 } });
  client.message({ print: { mc_percent: 83 } });
  assert.equal(session.view().phase, 'fault');
  client.message({ print: { print_error: 0 } });
  assert.equal(session.view().phase, 'paused');
  client.message({ print: { gcode_state: 'FAILED' } });
  assert.equal(session.view().phase, 'fault');
  client.message({ print: { gcode_state: 'FINISH' } });
  client.message({ print: { gcode_state: 'FINISH' } });
  assert.equal(finished, 1);
  session.reconnect();
  await flush();
  mock.clock.advance(500);
  mock.clients[1].online();
  mock.clients[1].message({ print: { gcode_state: 'FINISH' } });
  assert.equal(finished, 1);
  await session.stop();
});

test('short sessions keep staged backoff and a stable session resets the attempt counter', async () => {
  const mock = fakeMqtt();
  const session = new PrinterSession(printer(), mock);
  session.start();
  for (let index = 0; index < 6; index += 1) {
    mock.clients[index].online();
    mock.clients[index].emit('close');
    await flush();
    mock.clock.advance(index === 5 ? 59500 : 10000);
  }
  assert.equal(mock.clients.length, 6);
  mock.clock.advance(500);
  assert.equal(mock.clients.length, 7);
  const stable = mock.clients[6];
  stable.online();
  for (let i = 0; i < 3; i += 1) {
    mock.clock.advance(10000);
    stable.emit('packetreceive', { cmd: 'pingresp' });
  }
  stable.emit('close');
  await flush();
  mock.clock.advance(10000);
  assert.equal(mock.clients.length, 8);
  await session.stop();
});

test('connection test reuses the session and returns safe authentication or missing-data errors', async () => {
  const mock = fakeMqtt();
  const session = new PrinterSession(printer(), mock);
  session.start();
  const pending = session.test();
  const [client] = mock.clients;
  client.online();
  mock.clock.advance(500);
  client.message(frame);
  assert.equal(await pending, 'ok');
  assert.equal(client.sent.length, 1);
  const empty = session.test();
  mock.clock.advance(11000);
  assert.equal(await empty, 'noData');
  assert.equal(mock.clients.length, 1);
  const bad = session.test();
  client.emit('error', { code: 5 });
  assert.equal(await bad, 'auth');
  await session.stop();
});

test('registry shares one MQTT session across references, isolates serials and retires old transports', async () => {
  const mock = fakeMqtt();
  const registry = new Registry({ sessionFactory: (config) => new PrinterSession(config, mock) });
  const one = printer();
  const alias = { ...one, id: 'same-printer' };
  const two = printer({ id: 'second', serial: 'SIMULATOR002' });
  registry.sync([one, alias, two], new Set([one.id, alias.id, two.id]));
  assert.equal(mock.clients.length, 2);
  assert.equal(registry.get(one.id), registry.get(alias.id));
  mock.clients.forEach((client) => client.online());
  mock.clients[0].message(frame);
  mock.clients[1].message({ print: { mc_percent: 0 } });
  assert.equal(registry.get(one.id).session.view().progress, 68);
  assert.equal(registry.get(two.id).session.view().progress, 0);
  registry.sync([one, alias, two], new Set([alias.id, two.id]));
  assert.equal(mock.clients.length, 2);
  registry.sync([{ ...one, ip: '127.0.0.2' }, two], new Set([one.id, two.id]));
  assert.equal(mock.clients[0].ended, true);
  await registry.get(one.id).ready;
  assert.equal(mock.clients.length, 3);
  assert.equal(registry.get(one.id).session.view().progress, undefined);
  await registry.stop();
  assert.ok(mock.clients.every((client) => client.ended));
});

class FakeHost extends EventEmitter {
  frames = [];
  notices = [];
  settings = [];
  setBaseDataIcon(context, image) { this.frames.push({ context, image }); return true; }
  toast(text) { this.notices.push(text); }
  sendToPropertyInspector(context, payload) { this.settings.push({ context, payload }); }
}

test('12 free-positioned Actions share one connection and redraw only changed visible keys', async (t) => {
  const mock = fakeMqtt();
  const host = new FakeHost();
  const store = { settings: { printers: [printer()], refreshMs: 1000 } };
  const controller = new Controller(host, { store, sessionFactory: (config) => new PrinterSession(config, mock) });
  t.after(() => controller.stop());
  const contexts = legacyActions.map((id, index) => ({ uuid: `${uuid}.${id}`, key: `6_${index}`, actionid: `a${index}` }));
  for (const key of contexts) host.emit('message', { cmd: 'add', ...key });
  assert.equal(mock.clients.length, 1);
  const [client] = mock.clients;
  client.online();
  client.message(frame);
  host.frames.length = 0;
  controller.paint();
  assert.equal(host.frames.length, 12);
  assert.deepEqual(host.frames.map(({ context }) => context), contexts);
  const job = Buffer.from(host.frames.find(({ context }) => context.uuid.endsWith('.job')).image.split(',')[1], 'base64').toString();
  assert.match(job, /机械臂支架/);
  client.message(frame);
  controller.paint();
  assert.equal(host.frames.length, 12);
  host.emit('message', { cmd: 'setactive', ...contexts[0], active: false });
  client.message({ print: { mc_percent: 70 } });
  controller.paint();
  assert.equal(host.frames.length, 13); // Job summary also shows progress.
  host.emit('message', { cmd: 'setactive', ...contexts[0], key: '2_8', active: true });
  assert.equal(host.frames.at(-1).context.key, '2_8');
  host.emit('message', { cmd: 'clear', param: [contexts[0]] });
  assert.equal(controller.instances.size, 12); // Ignore a delayed clear for the old position.
  host.emit('message', { cmd: 'clear', param: [{ ...contexts[0], key: '2_8' }, ...contexts.slice(1)] });
  assert.equal(controller.instances.size, 0);
  assert.equal(controller.timer, null);
  await flush();
  assert.equal(client.ended, true);
  assert.equal(mock.clock.timers.size, 0);
});

test('uses the current Studio language across restarts and inspector opens without saving it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-locale-test-'));
  const host = new FakeHost();
  const prior = { language: 'es_ES', refreshMs: 1500 };
  const storeBeforeUpgrade = new ConfigStore(dir);
  writeFileSync(storeBeforeUpgrade.file, JSON.stringify(prior));
  const store = new ConfigStore(dir);
  const controller = new Controller(host, { store, language: 'de-DE' });
  t.after(async () => {
    await controller.stop();
    rmSync(dir, { force: true, recursive: true });
  });
  const context = { uuid: `${uuid}.online`, key: '0_0', actionid: 'locale' };
  const svg = () => Buffer.from(host.frames.at(-1).image.split(',')[1], 'base64').toString();
  controller.receive({ cmd: 'add', ...context });
  assert.match(svg(), /xml:lang="de-DE"/);
  assert.equal(locale.normalize('es-MX'), 'es_ES');
  assert.equal(locale.normalize('pt-BR'), 'pt_PT');
  assert.equal(locale.normalize('fr-FR'), 'zh_CN');
  for (const [language, { tag }] of Object.entries(locale.data)) {
    controller.inspect(context, { type: 'load', studioLanguage: language });
    assert.ok(svg().includes(`xml:lang="${tag}"`));
    assert.equal(host.settings.at(-1).payload.language, language);
    assert.equal(store.view().printer, null);
    assert.equal(store.view().refreshMs, 1500);
  }
  controller.inspect(context, { type: 'load', studioLanguage: 'fr-FR' });
  assert.equal(host.settings.at(-1).payload.language, 'pt_PT');
  assert.equal(store.settings.language, undefined);
  assert.deepEqual(JSON.parse(readFileSync(store.file, 'utf8')), prior);
});

test('config accepts an encrypted write-only code, persists independently and returns no secret', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-config-test-'));
  const host = new FakeHost();
  const store = new ConfigStore(dir);
  const key = inspectorKey();
  const controller = new Controller(host, { store, key });
  t.after(async () => {
    await controller.stop();
    rmSync(dir, { force: true, recursive: true });
  });
  const context = { uuid: `${uuid}.online`, key: '0_0', actionid: 'inspector' };
  const accessCode = randomBytes(4).toString('hex');
  const publicKey = await webcrypto.subtle.importKey('jwk', key.publicKey,
    { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const crypt = await webcrypto.subtle.encrypt('RSA-OAEP', publicKey, Buffer.from(accessCode));
  const saved = { printer: { name: '演示机', ip: '127.0.0.1', serial: 'SIM-001' },
    refreshMs: 500, language: 'en', ciphertext: Buffer.from(crypt).toString('base64') };
  controller.inspect(context, { type: 'save', ...saved });
  assert.equal(host.settings.at(-1).payload.result, 'invalidSerial');
  saved.printer.serial = 'SIMULATOR001';
  controller.inspect(context, { type: 'save', ...saved });
  assert.equal(host.settings.at(-1).payload.result, 'saved');
  assert.equal(new ConfigStore(dir).settings.printers[0].accessCode === accessCode, true);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(store.file, 'utf8')), 'language'), false);
  if (process.platform !== 'win32') assert.equal(statSync(store.file).mode & 0o777, 0o600);
  delete saved.ciphertext;
  controller.inspect(context, { type: 'save', ...saved, refreshMs: 600 });
  assert.equal(host.settings.at(-1).payload.refreshMs, 600);
  controller.inspect(context, { type: 'load' });
  assert.equal(host.settings.at(-1).payload.printer.hasCode, true);
  assert.equal(JSON.stringify(host.settings).includes(accessCode), false);
  assert.equal(normalizePrinter({ ip: '192.168.0.1.invalid', serial: 'SIMULATOR001' }, accessCode).error, 'invalidIp');
});

test('all SVGs distinguish missing fields, zero, stale and offline and escape UTF-8 job names', () => {
  const data = { link: 'online', freshness: 'live', job: '弹夹<&"测试𠮷🧪🧪🧪🧪🧪🧪🧪', progress: 0 };
  for (const action of actions) {
    const svg = renderKey(action, displayModel(action, data));
    assert.ok(Buffer.byteLength(svg) < 4096);
    assert.match(svg, /width="196" height="196"/);
  }
  assert.match(renderKey('job', displayModel('job', data)), /弹夹&lt;&amp;&quot;测试/);
  assert.match(renderKey('progress', displayModel('progress', data)), /0%/);
  assert.match(renderKey('chamber', displayModel('chamber', data)), />--</);
  assert.match(renderKey('progress', displayModel('progress', { ...data, freshness: 'stale' })), /数据陈旧/);
  assert.match(renderKey('progress', displayModel('progress', { link: 'offline' }, 'en')), /Offline/);
});

test('diagnostic export contains only known events and timestamps', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-diagnostic-test-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const diagnostic = diagnostics(dir);
  const unsanitized = randomBytes(8).toString('hex');
  diagnostic('plugin.started');
  diagnostic(unsanitized);
  diagnostic(`mqtt.failed.${unsanitized}`);
  diagnostic('mqtt.test.auth');
  const log = readFileSync(join(dir, 'diagnostics.log'), 'utf8');
  assert.equal(log.includes(unsanitized), false);
  assert.deepEqual(log.trim().split('\n').map((line) => line.split(' ')[1]), ['plugin.started', 'mqtt.test.auth']);
});
