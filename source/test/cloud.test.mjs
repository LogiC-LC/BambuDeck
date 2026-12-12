import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, webcrypto } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CloudApi, CloudError, brokerFor } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/cloud/api.js';
import { CloudAccount } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/cloud/account.js';
import { credentialVault } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/cloud/vault.js';
import { CloudPrinterSession, LanPrinterSession } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';
import { diagnostics } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/diagnostics.js';
import { ConfigStore, inspectorKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/config.js';
import { Controller } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/controller.js';
import { uuid } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/host.js';
import { fakeMqtt, flush, frame, printer as localPrinter } from './helpers.mjs';

const syntheticToken = () => randomBytes(36).toString('base64url');
const otp = '034182';
const exampleEmail = 'simulation@example.invalid';
const binding = { dev_id: 'SIMULATOR001', name: '模拟机', dev_model_name: 'Demo Model' };
const selected = { serial: binding.dev_id, name: binding.name, model: binding.dev_model_name };
const cloudPrinter = (extra = {}) => ({ id: 'cloud', ...selected, mode: 'cloud',
  username: 'u_simulation', token: syntheticToken(), region: 'cn', expires: null, ...extra });

function http(replies, now, diagnostic) {
  const calls = [];
  const api = new CloudApi({ now, diagnostic, async transport(url, options) {
    calls.push({ url, ...options });
    const next = replies.shift();
    if (!next) throw new Error('Unexpected cloud request');
    if (next.error) throw next.error;
    return { status: next.status ?? 200, headers: next.headers || {}, text: next.text ?? JSON.stringify(next.json ?? null) };
  } });
  return { api, calls };
}

function memoryVault() {
  let current;
  return {
    async save(entry) { current = { ...entry }; },
    async read() { return current ?? null; },
    async clear() { current = null; }
  };
}

function config(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bambudeck-cloud-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return new ConfigStore(dir);
}

test('cloud email flow uses region endpoints and binds printers with a single bearer credential', async () => {
  const token = syntheticToken();
  const { api, calls } = http([{ json: { code: 0 } }, { json: { data: { accessToken: token } } },
    { json: { data: { uidStr: '01234' } } }, { json: { devices: [binding, binding, { dev_id: 'a/b' }] } }]);
  assert.equal((await api.sendEmail('cn', exampleEmail)).challenge, 'email');
  const answer = await api.login('cn', exampleEmail, { code: otp });
  assert.equal(answer.token === token, true);
  const credential = await api.authorize('cn', answer.token);
  assert.equal(credential.username, 'u_01234');
  assert.deepEqual(credential.printers, [selected]);
  assert.equal(calls[0].url, 'https://api.bambulab.cn/v1/user-service/user/sendemail/code');
  assert.ok(JSON.parse(calls[0].body).type === 'codeLogin');
  assert.ok(JSON.parse(calls[1].body).code === otp);
  assert.equal(calls[2].url, 'https://api.bambulab.cn/v1/design-user-service/my/preference');
  assert.equal(calls[2].headers.Cookie, undefined);
  assert.equal(calls[2].headers.Authorization === `Bearer ${token}`, true);
  assert.equal(calls[3].url, 'https://api.bambulab.cn/v1/iot-service/api/user/bind');
  assert.equal(calls[3].headers.Authorization === `Bearer ${token}`, true);
  assert.equal(calls[2].method, 'GET');
  assert.equal(calls[3].method, 'GET');
  assert.equal(calls[2].body, undefined);
  assert.equal(calls[3].body, undefined);
  assert.equal(calls.every(({ headers }) => headers['User-Agent'] === 'BambuDeck/1.2.1'), true);
  assert.equal(brokerFor('cn'), 'cn.mqtt.bambulab.com');
  assert.equal(brokerFor('international'), 'us.mqtt.bambulab.com');
});

test('password TOTP uses the site CSRF handshake and keeps unrelated cookies out', async () => {
  const token = syntheticToken();
  const key = syntheticToken();
  const csrf = syntheticToken();
  const { api, calls } = http([{ json: { loginType: '', tfaKey: key } },
    { headers: { 'set-cookie': [`ignored=one; Path=/`, `bbl_csrf_token=${csrf}; Path=/`] } },
    { headers: { 'set-cookie': [`token=${token}; HttpOnly`] } }]);
  const challenge = await api.login('international', exampleEmail, { password: syntheticToken() });
  assert.equal(challenge.challenge, 'totp');
  assert.equal((await api.totp('international', challenge.key, otp)).token === token, true);
  assert.equal(calls[0].url, 'https://api.bambulab.com/v1/user-service/user/login');
  assert.equal(calls[1].url, 'https://bambulab.com/api/csrf');
  assert.equal(calls[2].url, 'https://bambulab.com/api/sign-in/tfa');
  assert.equal(calls[2].headers.Cookie === `bbl_csrf_token=${csrf}`, true);
  assert.equal(calls[2].headers['x-bbl-csrf-token'] === csrf, true);
  assert.equal(JSON.parse(calls[2].body).tfaCode === otp, true);
  assert.equal(calls[2].headers.Authorization, undefined);
});

test('rate limit, forbidden replies, missing CSRF and redirects never trigger fallback requests', async () => {
  let now = 1000;
  const { api, calls } = http([{ status: 429, headers: { 'retry-after': '120' } }, { status: 403 },
    { status: 302, headers: { location: 'https://example.invalid' } }, {}], () => now);
  await assert.rejects(api.sendEmail('cn', exampleEmail), { code: 'cloudRate', retryMs: 120000 });
  await assert.rejects(api.sendEmail('cn', exampleEmail), { code: 'cloudCooldown' });
  assert.equal(calls.length, 1);
  now += 120001;
  await assert.rejects(api.sendEmail('cn', exampleEmail), { code: 'cloudBlocked' });
  await assert.rejects(api.sendEmail('cn', exampleEmail), { code: 'cloudCooldown' });
  assert.equal(calls.length, 2);
  await assert.rejects(api.sendEmail('international', exampleEmail), { code: 'cloudRedirect' });
  await assert.rejects(api.totp('international', syntheticToken(), otp), { code: 'cloudCsrf' });
  assert.equal(calls.length, 4);
});

test('expired JWT is declined offline while active JWT uses its uid without querying profile', async () => {
  const now = 2000000000000;
  const buildJwt = (exp) => `aGVhZGVy.${Buffer.from(JSON.stringify({ uid: 'simulation', exp })).toString('base64url')}.signature`;
  const { api, calls } = http([{ json: { data: [] } }], () => now);
  await assert.rejects(api.authorize('international', buildJwt(now / 1000 - 1)), { code: 'cloudReauth' });
  assert.equal(calls.length, 0);
  const auth = await api.authorize('international', buildJwt(now / 1000 + 20));
  assert.equal(auth.expires, now + 20000);
  assert.equal(auth.username, 'u_simulation');
  assert.equal(calls.length, 1);
});

test('cloud account persists only nonsecret printer settings and signs out of the vault', async (t) => {
  const store = config(t);
  store.save({ ...store.settings, printers: [localPrinter()] });
  const vault = memoryVault();
  const token = syntheticToken();
  const events = [];
  const api = { sendEmail: async () => ({ challenge: 'email' }),
    login: async () => ({ token }), authorize: async (region) => ({
      token, username: 'u_simulation', region, expires: null, printers: [selected]
    }) };
  const service = new CloudAccount(store, { api, vault, diagnostic: (event) => events.push(event) });
  const region = { region: 'international' };
  assert.equal((await service.command('one', 'cloud.email', region, { email: exampleEmail })).result, 'cloudEmailNeeded');
  assert.equal((await service.command('two', 'cloud.code', region, { code: otp })).result, 'cloudChallengeExpired');
  assert.equal((await service.command('one', 'cloud.code', region, { code: otp })).result, 'cloudSignedIn');
  assert.equal((await service.command('one', 'cloud.select', { ...region, serial: 'NOTBOUND', refreshMs: 1000 })).result, 'cloudPrinterMissing');
  assert.equal((await service.command('one', 'cloud.select', { ...region, serial: selected.serial, refreshMs: 1000 })).result, 'cloudSelected');
  const disk = readFileSync(store.file, 'utf8');
  for (const value of [token, otp, exampleEmail]) assert.equal((disk + JSON.stringify(events) + JSON.stringify(service.view('one'))).includes(value), false);
  assert.equal(store.settings.printers.length, 1);
  assert.equal((await vault.read())?.token === token, true);
  const restarted = new CloudAccount(new ConfigStore(store.dir), { vault, api });
  await restarted.initialize();
  assert.equal(restarted.printer()?.serial, selected.serial);
  restarted.invalidate();
  assert.equal(restarted.view('one').status, 'cloudReauth');
  assert.equal(restarted.printer(), null);
  assert.equal((await restarted.command('one', 'cloud.logout', region)).result, 'cloudLoggedOut');
  assert.equal(await vault.read(), null);
  assert.equal(new ConfigStore(store.dir).settings.cloud.printer, null);
  assert.equal(new ConfigStore(store.dir).settings.printers.length, 1);
});

test('rejected credentials cool down and a vault failure never falls back to file storage', async (t) => {
  const store = config(t);
  const token = syntheticToken();
  const api = {
    login: async () => { throw new CloudError('cloudDenied'); },
    authorize: async (region) => ({ token, username: 'u_simulation', region, expires: null, printers: [selected] })
  };
  const vault = { ...memoryVault(), async save() { throw new CloudError('cloudVault'); } };
  let now = 0;
  const service = new CloudAccount(store, { api, vault, now: () => now });
  const region = { region: 'cn' };
  const secret = { email: exampleEmail, password: syntheticToken() };
  assert.equal((await service.command('one', 'cloud.password', region, secret)).result, 'cloudDenied');
  assert.equal((await service.command('one', 'cloud.password', region, secret)).result, 'cloudCooldown');
  now += 15001;
  assert.equal((await service.command('one', 'cloud.token', region, { token })).result, 'cloudVault');
  assert.equal(store.settings.cloud.key, null);
});

test('Windows and macOS vault adapters keep secrets off command arguments', async () => {
  const entry = { token: syntheticToken(), id: '00000000-0000-4000-8000-000000000001',
    username: 'u_simulation', expires: null, region: 'cn' };
  const encoded = Buffer.from(JSON.stringify(entry)).toString('base64');
  for (const platform of ['darwin', 'win32']) {
    const calls = [];
    let stored = false;
    const vault = credentialVault({ platform, async execute(command, args, input) {
      calls.push([command, args, input]);
      if (input) stored = true;
      if (args.includes('delete-generic-password') || args.at(-1).endsWith("-Operation 'remove'")) stored = false;
      return { code: 0, out: stored ? encoded + '\n' : '', err: '' };
    } });
    await vault.save(entry);
    assert.equal((await vault.read()).token === entry.token, true);
    await vault.clear();
    assert.equal(calls.some(([, , input]) => input?.includes(encoded)), true);
    assert.equal(calls.some(([, args]) => args.join(' ').includes(entry.token) || args.join(' ').includes(encoded)), false);
    assert.equal(stored, false);
  }
});

test('hybrid inspector envelope supports long tokens and rejects tampering', async () => {
  const key = inspectorKey();
  const token = randomBytes(1400).toString('base64url');
  const rsa = await webcrypto.subtle.importKey('jwk', key.publicKey, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const bytes = randomBytes(32);
  const iv = randomBytes(12);
  const aes = await webcrypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt']);
  const body = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, Buffer.from(JSON.stringify({ token })));
  const wrappedKey = await webcrypto.subtle.encrypt('RSA-OAEP', rsa, bytes);
  const envelope = { data: Buffer.from(body).toString('base64'), iv: iv.toString('base64'), wrappedKey: Buffer.from(wrappedKey).toString('base64') };
  assert.equal(key.openEnvelope(envelope).token === token, true);
  assert.equal(key.openEnvelope({ ...envelope, iv: Buffer.alloc(12).toString('base64') }), null);
});

test('cloud MQTT uses verified TLS, startup and recovery pushall, backoff on silence, and passive connection testing', async () => {
  const mock = fakeMqtt();
  const session = new CloudPrinterSession(cloudPrinter(), { connect: mock.connect, clock: mock.clock });
  session.start();
  const [client] = mock.clients;
  assert.equal(client.options.host, 'cn.mqtt.bambulab.com');
  assert.equal(client.options.rejectUnauthorized, true);
  assert.equal(client.options.username, 'u_simulation');
  assert.match(client.options.clientId, /^BambuDeck_/);
  assert.equal(client.options.keepalive, 30);
  client.online();
  const probe = session.test();
  mock.clock.advance(2000);
  client.message(frame);
  assert.equal(await probe, 'ok');
  assert.equal(await session.test(), 'ok');
  // Broker keepalive alone must not mask an unresponsive printer: proactive pushall runs at 90s,
  // enters stale at 120s, retries recovery pushall, and reconnects with cloud backoff if unanswered.
  for (let i = 0; i < 4; i++) {
    mock.clock.advance(30000);
    client.emit('packetreceive', { cmd: 'pingresp' });
  }
  assert.equal(session.view().freshness, 'stale');
  assert.ok(client.sent.length >= 2);
  assert.equal(client.sent.every(({ payload }) => payload.pushing.command === 'pushall'), true);
  // After two unanswered stale recovery pushalls, session fails and backs off instead of staying falsely online.
  for (let i = 0; i < 2; i++) {
    mock.clock.advance(30000);
    if (!client.ended) client.emit('packetreceive', { cmd: 'pingresp' });
  }
  assert.equal(session.view().link, 'offline');
  assert.equal(client.ended, true);
  await flush();
  // Advance to the scheduled 30s cloud backoff retry (failed at ~167s -> retry at ~197s).
  mock.clock.advance(16000);
  const replacement = mock.clients[1];
  assert.ok(replacement);
  replacement.online();
  mock.clock.advance(2000);
  replacement.message({ print: { mc_percent: 0 } });
  assert.equal(session.view().progress, 0);
  assert.equal(replacement.sent.length, 1);
  await session.stop();
});

test('cloud MQTT stops on auth, blocks stale token connections, and bounds rate-limit retries', async () => {
  const make = (extra) => {
    const mock = fakeMqtt();
    const session = new CloudPrinterSession(cloudPrinter(extra), { connect: mock.connect, clock: mock.clock });
    session.start();
    return { session, mock };
  };
  const invalid = make();
  invalid.mock.clients[0].emit('error', { code: 5 });
  await flush();
  invalid.mock.clock.advance(600000);
  assert.equal(invalid.mock.clients.length, 1);
  assert.equal(invalid.session.view().link, 'reauth');
  assert.equal(await invalid.session.test(), 'cloudMqttAuth');
  const expired = make({ expires: 1 });
  assert.equal(expired.mock.clients.length, 0);
  assert.equal(expired.session.view().link, 'reauth');
  const limited = make();
  limited.mock.clients[0].emit('error', { code: 159 });
  limited.session.reconnect();
  await flush();
  limited.mock.clock.advance(120000);
  limited.mock.clients[1].emit('error', { code: 159 });
  await flush();
  limited.mock.clock.advance(300000);
  limited.mock.clients[2].emit('error', { code: 159 });
  limited.mock.clock.advance(600000);
  assert.equal(limited.mock.clients.length, 3);
  assert.equal(await limited.session.test(), 'cloudRate');
  assert.equal(limited.session.view().link, 'rateLimited');
  await Promise.all([invalid.session.stop(), expired.session.stop(), limited.session.stop()]);
});

test('switching LAN and cloud for the same serial retires the old socket before starting, across keys', async (t) => {
  const store = config(t);
  const lan = localPrinter();
  store.save({ ...store.settings, printers: [lan] });
  const mock = fakeMqtt();
  const host = new EventEmitter();
  host.setBaseDataIcon = () => true;
  host.toast = () => {};
  const vault = memoryVault();
  const api = { authorize: async (region, token) => ({ token, username: 'u_simulation', region, expires: null, printers: [selected] }) };
  const controller = new Controller(host, { store, cloud: { api, vault },
    sessionFactory: (p) => new (p.mode === 'cloud' ? CloudPrinterSession : LanPrinterSession)(p, {
      connect: (options) => {
        assert.equal(mock.clients.every((client) => client.ended), true);
        return mock.connect(options);
      }, clock: mock.clock
    })
  });
  t.after(() => controller.stop());
  for (const [i, action] of ['progress', 'status', 'job', 'fan', 'online'].entries()) {
    controller.receive({ cmd: 'add', uuid: `${uuid}.${action}`, key: `${i}_0`, actionid: `cloud-${i}` });
  }
  assert.equal(mock.clients.length, 1);
  assert.equal(mock.clients[0].options.username, 'bblp');
  await controller.cloud.command('one', 'cloud.token', { region: 'international' }, { token: syntheticToken() });
  await controller.cloud.command('one', 'cloud.select', { serial: selected.serial, refreshMs: 500, language: 'ja_JP' });
  assert.equal(Object.hasOwn(store.settings, 'language'), false);
  await controller.registry.get('cloud').ready;
  assert.equal(mock.clients.length, 2);
  assert.equal(mock.clients[1].options.host, 'us.mqtt.bambulab.com');
  assert.equal(mock.clients[0].ended, true);
});

test('mainland token authorization uses only mainland API routes and rejects a missing region', async () => {
  const token = syntheticToken();
  const { api, calls } = http([{ json: { uid: '12345678901' } }, { json: { data: { devices: [binding] } } }]);
  await assert.rejects(api.authorize('unknown', token), { code: 'cloudRegionInvalid' });
  assert.equal(calls.length, 0);
  const record = await api.authorize('cn', token);
  assert.equal(record.username, 'u_12345678901');
  assert.equal(record.region, 'cn');
  assert.equal(calls.length, 2);
  assert.equal(calls.every((entry) => new URL(entry.url).hostname === 'api.bambulab.cn'), true);
  assert.equal(calls.every((entry) => entry.headers.Authorization === `Bearer ${token}` && !entry.headers.Cookie), true);
  assert.equal(record.printers[0].serial, selected.serial);
});

test('mainland phone login guides users to Access Token without requesting an email login', async (t) => {
  const store = config(t);
  const { api, calls } = http([]);
  const service = new CloudAccount(store, { api, vault: memoryVault() });
  const result = await service.command('one', 'cloud.password', { region: 'cn' },
    { email: '1' + '0'.repeat(10), password: syntheticToken() });
  assert.equal(result.result, 'cnTokenRequired');
  assert.equal(calls.length, 0);
});

test('HTTP diagnostics distinguish 401, edge challenge, 403, 429, service and network failures with no raw values', async (t) => {
  const token = syntheticToken();
  const remote = syntheticToken();
  const store = config(t);
  let now = 1000;
  const { api, calls } = http([
    { status: 401, json: { code: 401, message: remote, accessToken: token } },
    { status: 401, json: { code: 4, error: 'Please login.', device: token } },
    { status: 403, json: { error: `Permission failure ${token}` } },
    { status: 403, headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
      text: `<!doctype html><html>Just a moment ${remote}</html>` },
    { status: 429, headers: { 'retry-after': '120' }, json: { error: 'Too many requests.' } },
    { status: 503, headers: { 'cf-ray': remote }, json: { error: 'Service unavailable.' } },
    { error: { code: 'ENOTFOUND', message: remote } },
    { error: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', message: remote } },
    { status: 418, json: { captchaId: remote, error: `Are you a robot? ${token}` } },
    { status: 407, json: {} }
  ], () => now, diagnostics(store.dir));
  for (const [index, result] of ['cloudUnauthorized', 'cloudReauth', 'cloudBlocked', 'cloudChallenge',
    'cloudRate', 'cloudServer', 'cloudNetwork', 'cloudHttpTls', 'cloudChallenge', 'cloudProxyAuth'].entries()) {
    await assert.rejects(api.authorize('cn', token), (error) => error.code === result && error.detail.stage === 'validateToken');
    assert.equal(calls.length, index + 1);
    now += 600000;
  }
  const log = readFileSync(join(store.dir, 'diagnostics.log'), 'utf8');
  assert.equal(log.includes(token) || log.includes(remote), false);
  const entries = log.trim().split('\n').map((line) => JSON.parse(line.slice(line.indexOf('{'))));
  assert.deepEqual(entries.map(({ status }) => status), [401, 401, 403, 403, 429, 503, null, null, 418, 407]);
  assert.equal(entries[0].response.redactedText, true);
  assert.deepEqual(entries[1].response.markers, ['please-login']);
  assert.deepEqual(entries[3].response.markers, ['challenge']);
  assert.equal(entries[6].net, 'ENOTFOUND');
  assert.equal(entries[8].response.markers.includes('captcha'), true);
  assert.equal(entries.every(({ method, host, path, auth }) => method === 'GET' && host === 'api.bambulab.cn'
    && path === '/v1/design-user-service/my/preference' && auth === 'bearer'), true);
});

test('binding refusal is diagnosed separately after successful mainland Token validation', async (t) => {
  const token = syntheticToken();
  const store = config(t);
  const { api, calls } = http([{ json: { uid: 991 } }, { status: 403, json: { error: 'Forbidden.' } }],
    Date.now, diagnostics(store.dir));
  await assert.rejects(api.authorize('cn', token), { code: 'cloudBlocked', detail: { stage: 'deviceList', status: 403 } });
  assert.equal(calls.length, 2);
  const log = readFileSync(join(store.dir, 'diagnostics.log'), 'utf8');
  assert.match(log, /"stage":"deviceList".+"path":"\/v1\/iot-service\/api\/user\/bind".+"status":403/);
  assert.equal(log.includes(token), false);
});

test('cloud MQTT traces the actual China broker and CONNACK authentication code', async (t) => {
  const store = config(t);
  const mock = fakeMqtt();
  const device = cloudPrinter();
  const session = new CloudPrinterSession(device, { connect: mock.connect, clock: mock.clock });
  session.on('diagnostic', diagnostics(store.dir));
  session.start();
  const testResult = session.test();
  mock.clients[0].emit('error', { code: 5, message: device.token });
  assert.equal(await testResult, 'cloudMqttAuth');
  await session.stop();
  const log = readFileSync(join(store.dir, 'diagnostics.log'), 'utf8');
  assert.match(log, /"stage":"connect".+"host":"cn.mqtt.bambulab.com","port":8883,"result":"auth","reasonCode":5/);
  assert.equal(log.includes(device.token) || log.includes(device.username) || log.includes(device.serial), false);
});
