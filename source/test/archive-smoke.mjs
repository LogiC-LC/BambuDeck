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
assert.equal(manifest.Actions.length, 21);
for (const action of manifest.Actions) {
  for (const path of [action.Icon, action.PropertyInspectorPath, action.States[0].Image]) {
    assert.ok(files[`${folder}/${path}`]);
  }
}

const { codes } = require('./assets/i18n/locales.js');
for (const locale of codes) {
  const catalogue = JSON.parse(Buffer.from(files[`${folder}/${locale}.json`]));
  assert.deepEqual(catalogue.Actions.map((action) => action.UUID), manifest.Actions.map((action) => action.UUID));
  assert.ok(catalogue.Actions.every((action) => action.Name && action.States[0].Name));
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
  assert.match(log, /mqtt\.test\.ok/);
  assert.match(log, /plugin\.stopped/);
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
