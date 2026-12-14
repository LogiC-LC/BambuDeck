import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createPublicKey, publicEncrypt } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { broker } from './broker.mjs';
import { until } from './helpers.mjs';

const output = fileURLToPath(new URL('../../', import.meta.url));
const folder = 'com.ulanzi.bambudeck.ulanziPlugin';
const require = createRequire(fileURLToPath(new URL(`../${folder}/package.json`, import.meta.url)));
const { unzipSync } = require('fflate');
const { WebSocketServer } = require('ws');
const { version } = require('./package.json');
const release = version.replace(/^([0-9]+\.[0-9]+)\.0(?=-|$)/, '$1');
const archive = readFileSync(join(output, `BambuDeck-R${release}-Windows-macOS.zip`));
const checksumName = release === '1.0' ? 'SHA256SUMS.txt' : `SHA256SUMS-R${release}.txt`;
const checksum = readFileSync(join(output, checksumName), 'utf8').split(' ')[0];
assert.equal(createHash('sha256').update(archive).digest('hex'), checksum);
const files = unzipSync(archive);
const lock = JSON.parse(Buffer.from(files[`${folder}/package-lock.json`]));
for (const [path, record] of Object.entries(lock.packages)) {
  if (!path || record.optional) continue;
  const archived = files[`${folder}/${path}/package.json`];
  if (record.dev) assert.equal(archived, undefined);
  else assert.equal(JSON.parse(Buffer.from(archived)).version, record.version);
}
const manifest = JSON.parse(Buffer.from(files[`${folder}/manifest.json`]));
assert.deepEqual(manifest.Banner, [
  'assets/banners/BambuDeck-01-print-monitor.png',
  'assets/banners/BambuDeck-02-actions.png',
  'assets/banners/BambuDeck-03-ams.png'
]);
for (const path of manifest.Banner) {
  const png = Buffer.from(files[`${folder}/${path}`]);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', path);
  assert.equal(png.readUInt32BE(16), 960, path);
  assert.equal(png.readUInt32BE(20), 640, path);
}
assert.ok(files[`${folder}/assets/devices/LICENSE`]?.length);
console.log('Banner check passed: 3 ordered 960x640 PNGs and device artwork license.');
assert.equal(manifest.Actions.length, 21);
for (const action of manifest.Actions) {
  for (const path of [action.Icon, action.PropertyInspectorPath, action.States[0].Image]) {
    assert.ok(files[`${folder}/${path}`]);
  }
}

const { codes, data, normalize, guideFile } = require('./assets/i18n/locales.js');
for (const locale of codes) {
  const catalogue = JSON.parse(Buffer.from(files[`${folder}/${locale}.json`]));
  assert.deepEqual(catalogue.Actions.map((action) => action.UUID), manifest.Actions.map((action) => action.UUID));
  assert.equal(catalogue.Description, data[locale].description);
  assert.ok(catalogue.Actions.every((action, i) => action.Name === data[locale].catalogue[i] &&
    action.States[0].Name === action.Name && action.Tooltip === data[locale].tooltips[i]));
  for (const region of ['cn', 'international']) {
    assert.ok(files[folder + '/property-inspector/help/' + guideFile(locale, region)]);
  }
}
assert.ok(files[`${folder}/assets/i18n/copy.js`]);
assert.ok(files[`${folder}/assets/i18n/locales.js`]);

const temp = mkdtempSync(join(tmpdir(), 'bambu-deck-archive-'));
let mqtt;
let host;
let processChild;
try {
  for (const [path, bytes] of Object.entries(files)) {
    const segments = path.split('/');
    assert.equal(segments[0], folder);
    assert.ok(!path.includes('\\') && !path.includes(':') && !segments.includes('..'));
    assert.ok(!path.endsWith('.node') && !path.endsWith('/settings.json'));
    if (path.endsWith('/')) continue;
    const destination = join(temp, ...segments);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, bytes);
  }

  // A local simulated printer and WebSocket peer. No Studio or SDK simulator is launched.
  mqtt = await broker({ port: 8883 });
  host = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(host, 'listening');
  const config = join(temp, 'local-config');
  mkdirSync(config);
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ language: 'de_DE' }));
  processChild = spawn(process.execPath, ['plugin/app.js', '127.0.0.1', String(host.address().port), 'ko_KR'], {
    cwd: join(temp, folder), stdio: 'ignore',
    env: { ...process.env, BAMBUDECK_CONFIG_DIR: config }
  });
  const peer = await Promise.race([
    once(host, 'connection', { signal: AbortSignal.timeout(5000) }).then(([socket]) => socket),
    once(processChild, 'exit').then(() => { throw new Error('Archived plugin exited before connecting'); })
  ]);
  const messages = [];
  peer.on('message', (msg) => messages.push(JSON.parse(msg.toString())));
  await until(() => messages.some((msg) => msg.cmd === 'connected' && msg.uuid === manifest.UUID));
  const context = { uuid: manifest.Actions[0].UUID, key: '0_0', actionid: 'smoke-0' };
  const send = (cmd, fields = {}) => peer.send(JSON.stringify({ cmd, ...context, ...fields }));
  send('setactive', { cmdType: 'NOTIFY', code: 0, active: true });
  await until(() => messages.some(m => m.cmd === 'getSettings'));
  send('didReceiveSettings', { settings: {}, cmdType: 'REQUEST' });
  send('add');
  send('sendToPlugin', { payload: { type: 'load' } });
  const settings = await until(() => messages.find((msg) => msg.payload?.type === 'settings'));
  assert.equal(settings.payload.language, 'ko_KR');
  send('sendToPlugin', { payload: { type: 'load', studioLanguage: 'ja_JP' } });
  await until(() => messages.some((msg) => msg.payload?.type === 'settings' && msg.payload.language === 'ja_JP'));
  const { publicKey } = settings.payload;
  const ciphertext = publicEncrypt({
    key: createPublicKey({ key: publicKey, format: 'jwk' }), oaepHash: 'sha256'
  }, Buffer.from(mqtt.accessCode)).toString('base64');
  send('sendToPlugin', { payload: {
    type: 'save', printer: { name: '模拟打印机', ip: '127.0.0.1', serial: mqtt.serial },
    refreshMs: 500, language: 'zh_CN', ciphertext
  } });
  await until(() => messages.some((msg) => msg.payload?.result === 'saved'));
  send('sendToPlugin', { payload: { type: 'test' } });
  await until(() => messages.some((msg) => msg.payload?.result === 'ok'));
  const image = await until(() => messages.flatMap((msg) => msg.param?.statelist || []).find((row) =>
    /xml:lang="ja-JP".*68%/.test(Buffer.from(row.data.split(',')[1], 'base64').toString())));
  assert.equal(image.actionid, context.actionid);
  assert.equal(mqtt.metrics.peak, 1);
  assert.equal(mqtt.metrics.protocolOk, true);
  assert.equal(JSON.stringify(messages).includes(mqtt.accessCode), false);
  send('clear', { param: [context] });
  await until(() => mqtt.live() === 0);
  const childExit = once(processChild, 'exit');
  peer.close();
  assert.equal((await childExit)[0], 0);
  const log = readFileSync(join(config, 'diagnostics.log'), 'utf8');
  assert.equal(log.includes(mqtt.accessCode), false);
  for (const event of ['plugin.started', 'host.registration', 'settings.load.complete', 'controller.ready',
    'registry.ready', 'credentials.restore', 'settings.request', 'settings.received', 'icon.first',
    'action.registered', 'action.restored', 'action.active', 'inspector.load', 'inspector.reply']) {
    assert.ok(log.includes(' ' + event + ' '), event);
  }
  const startup = JSON.parse(log.split(' plugin.started ')[1].split('\n')[0]);
  assert.equal(startup.version, version);
  assert.equal(startup.pid, processChild.pid);
  assert.ok(startup.sessionId);
  assert.equal(startup.rawLanguage, 'ko_KR');
  assert.equal(startup.language, 'ko_KR');
  assert.match(log, /mqtt\.test\.ok/);
  assert.match(log, /plugin\.stopped/);
  // Cold starts share one settings file, with a simulated host supplying a different language.
  const saved = readFileSync(join(config, 'settings.json'));
  for (const language of [...codes, 'en-US', 'en-GB', 'fr-FR']) {
    const connection = once(host, 'connection', { signal: AbortSignal.timeout(5000) });
    processChild = spawn(process.execPath, ['plugin/app.js', '127.0.0.1', String(host.address().port), language], {
      cwd: join(temp, folder), stdio: 'ignore', env: { ...process.env, BAMBUDECK_CONFIG_DIR: config }
    });
    const [socket] = await connection;
    const received = [];
    socket.on('message', msg => received.push(JSON.parse(msg.toString())));
    await until(() => received.some(m => m.cmd === 'connected'));
    socket.send(JSON.stringify({ cmd: 'add', ...context, title: 'Desk 1' }));
    socket.send(JSON.stringify({ cmd: 'sendToPlugin', ...context, payload: { type: 'load' } }));
    const reply = await until(() => received.find(m => m.payload?.type === 'settings'));
    assert.equal(reply.payload.language, normalize(language));
    await until(() => received.flatMap(m => m.param?.statelist ?? []).some(row =>
      Buffer.from(row.data.split(',')[1], 'base64').toString().includes('xml:lang="' + data[normalize(language)].tag + '"')));
    assert.ok(!received.some(m => /^(setTitle|setSettings)$/i.test(m.cmd)));
    const exited = once(processChild, 'exit');
    socket.close();
    assert.equal((await exited)[0], 0);
    assert.deepEqual(readFileSync(join(config, 'settings.json')), saved);
    console.log('Cold start', language, '=>', reply.payload.language, 'settings unchanged');
  }
  console.log('Archive smoke passed: dependency checks, WebSocket handshake, encrypted settings, TLS MQTT mock, SVG, and cleanup.');
} finally {
  if (processChild && processChild.exitCode === null && processChild.signalCode === null) processChild.kill();
  if (host) {
    for (const peer of host.clients) peer.terminate();
    await new Promise((resolve) => host.close(resolve));
  }
  await mqtt?.stop();
  rmSync(temp, { recursive: true, force: true });
}
