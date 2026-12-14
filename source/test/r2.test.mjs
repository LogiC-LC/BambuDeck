import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigStore } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/config.js';
import { CloudAccount } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/cloud/account.js';
import { Controller } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/controller.js';
import { uuid } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/host.js';
import { CloudAccountSession, LanPrinterSession } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';
import { PrinterState } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/state.js';
import { actions, displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';
import { Clock, FakeMqtt, fakeMqtt, flush, printer } from './helpers.mjs';

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-r2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('All twelve R1.2.1 Action definitions retain structure and simplified Chinese names', () => {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
  const before = read('./fixtures/r1.2.1-manifest.json');
  const after = read('../com.ulanzi.bambudeck.ulanziPlugin/manifest.json');
  const zh = read('../com.ulanzi.bambudeck.ulanziPlugin/zh_CN.json');
  const localized = after.Actions.slice(0, 12).map(({ Tooltip, ...action }, i) => ({
    ...action, Name: zh.Actions[i].Name,
    States: action.States.map((state, j) => ({ ...state, Name: zh.Actions[i].States[j].Name }))
  }));
  assert.deepEqual(localized, before.Actions);
  assert.deepEqual(after.Actions.map(({ UUID }) => UUID), actions.map((id) => `${uuid}.${id}`));
  assert.equal(new Set(after.Actions.map(({ UUID }) => UUID)).size, 21);
  assert.deepEqual(after.OS, before.OS);
});

test('legacy configuration is backed up byte for byte, preserves credential lookup and stays idempotent', (t) => {
  const dir = directory(t);
  const device = printer();
  const cloud = { region: 'cn', key: '11223344-1234-1234-1234-123456789012', printer: { serial: 'CLDU0001', name: 'Cloud A' } };
  const alias = { ...device, id: 'legacy-alias' };
  const legacy = JSON.stringify({ mode: 'cloud', printers: [device, alias], refreshMs: 750, cloud }, null, 2);
  const file = join(dir, 'settings.json');
  const backup = join(dir, 'settings.r1.2.1.backup.json');
  writeFileSync(file, legacy);
  const store = new ConfigStore(dir);
  assert.equal(readFileSync(backup, 'utf8'), legacy);
  assert.equal(store.settings.printers[0].accessCode, device.accessCode);
  assert.equal(store.settings.lanActiveId, device.id);
  assert.equal(store.settings.printers[1].id, alias.id);
  assert.equal(store.settings.cloud.key, cloud.key);
  assert.deepEqual(store.settings.cloud.monitored, [cloud.printer.serial]);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).schemaVersion, 2);
  assert.equal(new ConfigStore(dir).settings.cloud.activeSerial, cloud.printer.serial);
  assert.equal(readFileSync(backup, 'utf8'), legacy);
  assert.equal(JSON.stringify(store.view()).includes(device.accessCode), false);
});

test('a second upgrade backs up settings updated during rollback', (t) => {
  const dir = directory(t);
  const one = JSON.stringify({ mode: 'lan', printers: [printer({ name: 'before upgrade' })] });
  const two = JSON.stringify({ mode: 'lan', printers: [printer({ name: 'after rollback' })] });
  const file = join(dir, 'settings.json');
  writeFileSync(file, one);
  new ConfigStore(dir);
  writeFileSync(file, two);
  assert.equal(new ConfigStore(dir).settings.printers[0].name, 'after rollback');
  assert.equal(readFileSync(join(dir, 'settings.r1.2.1.backup.json'), 'utf8'), one);
  const second = readdirSync(dir).find((name) => name.startsWith('settings.r1.2.1.backup-'));
  assert.equal(readFileSync(join(dir, second), 'utf8'), two);
});

test('migration failure keeps legacy bytes and never overwrites the source or invalid schema', (t) => {
  const dir = directory(t);
  const file = join(dir, 'settings.json');
  const legacy = JSON.stringify({ mode: 'lan', printers: [printer()] });
  writeFileSync(file, legacy);
  const backup = join(dir, 'settings.r1.2.1.backup.json');
  mkdirSync(backup);
  const store = new ConfigStore(dir);
  assert.equal(store.loadError, true);
  assert.throws(() => store.save(store.settings));
  assert.equal(readFileSync(file, 'utf8'), legacy);
  const newer = JSON.stringify({ schemaVersion: 99 });
  writeFileSync(file, newer);
  const unknown = new ConfigStore(dir);
  assert.throws(() => unknown.save(unknown.settings));
  assert.equal(readFileSync(file, 'utf8'), newer);
});

test('restoring a cloud credential automatically discovers all devices without silently enabling newly found printers', async (t) => {
  const store = new ConfigStore(directory(t));
  const id = '11223344-1234-1234-1234-123456789012';
  const initial = { serial: 'CLDU0001', name: 'Cloud A' };
  store.save({ ...store.settings, mode: 'cloud', cloud: { region: 'cn', key: id, printer: initial } });
  const listed = [initial, { serial: 'CLDU0002', name: 'Cloud B' }];
  const api = { devices: async () => listed };
  const vault = { read: async () => ({ id, region: 'cn', token: 'stub-token', username: 'u_stub' }) };
  const account = new CloudAccount(store, { api, vault });
  t.after(() => account.stop());
  await account.initialize();
  await account.discovery;
  assert.deepEqual(account.view().printers.map(({ serial }) => serial), listed.map(({ serial }) => serial));
  assert.deepEqual(account.view().monitored, [initial.serial]);
  const pick = await account.command('inspector', 'cloud.select', { serial: listed[1].serial, monitored: listed.map(({ serial }) => serial), refreshMs: 500 });
  assert.equal(pick.result, 'cloudSelected');
  assert.equal(account.printer().serial, listed[1].serial);
  assert.equal(account.connections().length, 2);
  assert.doesNotMatch(readFileSync(store.file, 'utf8'), /stub-token/);
});

const packet = (print) => ({ print });
const base = {
  ams: { tray_exist_bits: '7', tray_now: '128', ams: [
    { id: '0', home_flag: '128', humidity: '3', temp: '24', tray: [
      { id: '0', state: 1, cols: ['CF0066FF'] },
      { id: '1', state: 9, tray_type: 'PLA', tray_color: '221100ff', remain: 0 },
      { id: '2', state: 3, tray_type: 'PETG', remain: '42' },
      { id: '3', state: 0, tray_type: 'ABS', remain: 100 }
    ] },
    { id: '32', home_flag: '0', zone_info: [{ zone_id: '0', humidity_raw: '36', temp: '41', dry_time: 23 }],
      tray: Array.from({ length: 9 }, (_, id) => ({ id, tray_type: 'PLA', remain: 82, state: 9 })) },
    { id: '128', temp: 46, humidity_raw: 24, tray: [{ id: '0', tray_type: 'ASA', remain: 81 }] },
    { id: '134', tray: [{ id: '0', tray_type: 'PLA', remain: 10 }] },
    { id: '175', tray: [{ id: '12', tray_type: 'TPU', remain: 80 }] }
  ] },
  vt_tray: { id: '254', tray_type: 'ABS', remain: 0 },
  extruder: { state: 0, info: [{ id: 0, snow: 8199 }, { id: 1, snow: 65279 }] }
};

test('AMS full and sparse reports retain IDs, distinguish physical/stable, and preserve independent readings', () => {
  const state = new PrinterState('SIMULATOR001');
  assert.equal(state.merge(packet(base), 0), true);
  let { ams } = state.snapshot();
  assert.deepEqual(ams.units.map(({ id }) => id), [0, 32, 128, 134, 175]);
  assert.deepEqual(ams.units[0].trays.map(({ status, stable }) => [status, stable]),
    [['unknown-type', false], ['unknown-remain', true], ['loaded', true], ['empty', false]]);
  assert.equal(ams.units[0].trays[0].color, '#CF0066');
  assert.equal(ams.units[0].humidity, null);
  assert.equal(ams.units[0].level, 3);
  assert.equal(ams.units[1].trays.length, 9);
  assert.equal(ams.units[1].trays[8].remain, null);
  assert.equal(ams.units[1].zones[0].humidity, 36);
  assert.deepEqual(ams.current, { kind: 'tray', unit: 32, tray: 7, source: 'feed' });
  state.merge(packet({ ams: { ams: [{ id: '0', tray: [{ id: '2', remain: 49 }] }] },
    extruder: { state: 16 }, vir_slot: [{ id: 255, tray_type: 'TPU', remain: 7 }] }), 1);
  ams = state.snapshot().ams;
  assert.equal(ams.units[0].trays[2].type, 'PETG');
  assert.equal(ams.units[0].trays[2].remain, 49);
  assert.equal(ams.units[2].humidity, 24);
  assert.equal(ams.external.length, 2);
  assert.deepEqual(ams.current, { kind: 'external', tray: 255, source: 'feed' });
  state.merge(packet({ extruder: { info: [{ id: 1, snow: 255 }] } }), 1);
  assert.equal(state.snapshot().ams.current.kind, 'none');
  state.merge(packet({ command: 'push_status', msg: 0, ams: { ams: [] }, vir_slot: [] }), 1);
  assert.deepEqual(state.snapshot().ams.units, []);
  assert.deepEqual(state.snapshot().ams.external, []);
});

test('new 196 × 196 SVG Actions emit only supported units and paginate past 16 slots', () => {
  const state = new PrinterState('SIMULATOR001');
  state.merge(packet(base), 0);
  const view = { ...state.snapshot(), link: 'online', freshness: 'live', printerName: '<甲&乙>' };
  const model = (id, options) => displayModel(id, view, 'zh_CN', 0, options);
  const svg = (id, options) => renderKey(id, model(id, options), 'zh_CN');
  assert.match(svg('amsEnvironment', { unit: 0 }), /湿度等级 3/);
  assert.doesNotMatch(svg('amsEnvironment', { unit: 0 }), /3%/);
  assert.match(svg('amsEnvironment', { unit: 32, zone: 0 }), /36% RH/);
  assert.match(svg('amsDrying', { unit: 32 }), /23/);
  assert.match(svg('amsSlot', { unit: 0, tray: 1 }), /余量未知/);
  assert.doesNotMatch(svg('amsSlot', { unit: 0, tray: 1 }), /0%/);
  assert.equal(model('amsOverview', { page: 0 }).rows.length, 4);
  assert.equal(model('amsOverview', { page: 1 }).rows.at(-1).kind, 'external');
  assert.equal(model('amsOverview', { page: 1 }).rows.at(-1).shortLabel, '外');
  assert.match(svg('amsCurrent'), /AMS 32/);
  assert.match(svg('amsCurrent'), /08 · PLA/);
  assert.match(svg('amsCurrent'), /#39E75F/);
  assert.match(svg('printerCurrent'), /&lt;甲&amp;乙&gt;/);
});

class CloudPeer extends FakeMqtt {
  topics = new Set();
  rejectAdditional = false;
  dropAdditional = false;
  deniedTopics = new Set();
  subscribe(topic, _settings, done) {
    if (this.dropAdditional && this.topics.size) return;
    const qos = this.deniedTopics.has(topic) || (this.rejectAdditional && this.topics.size) ? 128 : 0;
    if (qos === 0) this.topics.add(topic);
    done(qos ? { code: qos } : null, [{ topic, qos }], { granted: [qos] });
  }
  unsubscribe(topics, done) {
    for (const topic of topics) this.topics.delete(topic);
    done();
  }
}
const work = [
  { serial: 'CLDU001', region: 'cn', username: 'u_stub', token: 'stub' },
  { serial: 'CLDU002', region: 'cn', username: 'u_stub', token: 'stub' },
  { serial: 'CLDU003', region: 'cn', username: 'u_stub', token: 'stub' }
];
const topic = (n) => `device/CLDU00${n}/report`;

test('cloud account uses one socket, verifies each SUBACK and isolates reports, AMS, job, and freshness', async (t) => {
  const client = new CloudPeer();
  const clock = new Clock();
  const session = new CloudAccountSession(work[0], { connect: () => client, clock });
  t.after(() => session.stop());
  session.update(work, work[0].serial);
  session.start();
  client.online();
  assert.deepEqual([...client.topics], [topic(1), topic(2), topic(3)]);
  client.message(packet({ mc_percent: 11, subtask_name: 'Alpha', ...base }), topic(1));
  client.message(packet({ mc_percent: 72, subtask_name: 'Beta' }), topic(2));
  client.message(packet({ mc_percent: 61, subtask_name: 'Non-member' }), 'device/OTHER/report');
  client.message(packet({ mc_percent: 28 }), topic(3), true);
  client.message(packet({ mc_percent: 19 }), topic(1));
  const [a, b, c] = work.map(({ serial }) => session.reports.get(serial));
  assert.equal(a.view().progress, 19);
  assert.equal(a.view().ams.units.length, 5);
  assert.equal(a.view().job, 'Alpha');
  assert.equal(b.view().progress, 72);
  assert.equal(b.view().ams.units.length, 0);
  assert.equal(b.view().job, 'Beta');
  assert.equal(c.view().subscription, 'granted');
  assert.equal(c.view().freshness, 'waiting');
  assert.equal(await b.test(), 'ok');
  clock.advance(2000);
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].payload.pushing.command, 'pushall');
});

test('cloud SUBACK rejection switches to a single topic on the same socket and clears previous data', async (t) => {
  const clock = new Clock();
  const client = new CloudPeer();
  client.rejectAdditional = true;
  const guard = {};
  let connects = 0;
  const session = new CloudAccountSession(work[0], { connect: () => { connects++; return client; }, clock, guard });
  t.after(() => session.stop());
  session.update(work, work[0].serial);
  session.start();
  client.online();
  client.message(packet({ mc_percent: 11, ...base }), topic(1));
  assert.equal(guard.single, true);
  assert.equal(session.reports.get(work[1].serial).view().link, 'blocked');
  assert.equal(session.reports.get(work[1].serial).reasonCode, 128);
  session.update(work, work[1].serial);
  assert.equal(connects, 1);
  assert.deepEqual([...client.topics], [topic(2)]);
  client.message(packet({ mc_percent: 18, ...base }), topic(1));
  assert.equal(session.reports.get(work[0].serial).view().link, 'standby');
  assert.equal(session.reports.get(work[1].serial).view().freshness, 'waiting');
  client.message(packet({ mc_percent: 62 }), topic(2));
  assert.equal(session.reports.get(work[1].serial).view().progress, 62);
  assert.equal(session.reports.get(work[1].serial).view().ams.units.length, 0);
  client.deniedTopics.add(topic(3));
  session.update(work, work[2].serial);
  assert.equal(session.reports.get(work[2].serial).view().link, 'blocked');
  assert.equal(client.topics.size, 0);
  session.update(work, work[0].serial);
  assert.equal(connects, 1);
  assert.deepEqual([...client.topics], [topic(1)]);
});

test('missing secondary SUBACK falls back after backoff and does not make repeated reconnect attempts', async (t) => {
  const clock = new Clock();
  const clients = [];
  const guard = {};
  const session = new CloudAccountSession(work[0], { clock, guard, connect: () => {
    const client = new CloudPeer();
    client.dropAdditional = true;
    clients.push(client);
    return client;
  } });
  t.after(() => session.stop());
  session.update(work, work[0].serial);
  session.start();
  clients[0].online();
  clock.advance(10000);
  await flush();
  assert.equal(guard.single, true);
  clock.advance(29000);
  assert.equal(clients.length, 1);
  clock.advance(3000);
  clients[1].online();
  assert.deepEqual([...clients[1].topics], [topic(1)]);
  assert.equal(clients.length, 2);
});

class ViewHost extends EventEmitter {
  frames = new Map();
  messages = [];
  setBaseDataIcon(context, data) {
    this.frames.set(context.actionid, Buffer.from(data.split(',')[1], 'base64').toString());
    return true;
  }
  send(message) { this.messages.push(message); return true; }
  sendToPropertyInspector(context, data) { this.messages.push({ ...context, ...data }); }
}

test('global previous/next/target switch cleanly while a fixed Action survives settings round-trip and removal', async (t) => {
  const directoryPath = directory(t);
  const store = new ConfigStore(directoryPath);
  const first = printer({ name: 'ALPHA' });
  const second = printer({ id: 'secondary', serial: 'SIMULATOR002', name: 'BETA' });
  store.save({ ...store.settings, printers: [first, second] });
  const mock = fakeMqtt();
  const host = new ViewHost();
  const controller = new Controller(host, { store, sessionFactory: (spec) => new LanPrinterSession(spec, mock) });
  t.after(() => controller.stop());
  const add = (id, action, settings) => {
    const ctx = { uuid: `${uuid}.${action}`, key: `${id}_0`, actionid: id };
    controller.receive({ cmd: 'add', ...ctx, settings });
    return ctx;
  };
  const global = add('a', 'progress');
  const fixed = add('b', 'progress');
  const next = add('c', 'printerNext');
  const previous = add('d', 'printerPrev');
  const select = add('e', 'printerSelect', { targetId: second.id });
  add('f', 'printerCurrent');
  controller.inspect(fixed, { type: 'action.save', options: { printerId: first.id } });
  assert.deepEqual(host.messages.find(({ cmd }) => cmd === 'setSettings').settings, { printerId: first.id });
  assert.equal(mock.clients.length, 2);
  for (const peer of mock.clients) peer.online();
  mock.clients[0].message(packet({ mc_percent: 31, subtask_name: 'First', ...base }));
  mock.clients[1].message(packet({ mc_percent: 67, subtask_name: 'Second' }));
  controller.paint();
  assert.match(host.frames.get(global.actionid), /31%/);
  controller.receive({ cmd: 'keydown', ...next });
  assert.match(host.frames.get(global.actionid), /67%/);
  assert.match(host.frames.get(fixed.actionid), /31%/);
  assert.match(host.frames.get('f'), /BETA/);
  controller.receive({ cmd: 'run', ...previous });
  assert.match(host.frames.get(global.actionid), /31%/);
  controller.receive({ cmd: 'run', ...select });
  assert.match(host.frames.get(global.actionid), /67%/);
  assert.equal(new ConfigStore(directoryPath).settings.lanActiveId, second.id);
  controller.inspect(fixed, { type: 'lan.remove', id: first.id });
  assert.doesNotMatch(host.frames.get(fixed.actionid), /31%|67%/);
  await flush();
  assert.equal(mock.clients[0].ended, true);
});
