import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { execFile, execFileSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { CloudPrinterSession, LanPrinterSession as PrinterSession } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';
import { printer, until } from './helpers.mjs';
import { broker } from './broker.mjs';

const require = createRequire(new URL('../com.ulanzi.bambudeck.ulanziPlugin/package.json', import.meta.url));
const mqtt = require('mqtt');

test('real TLS/MQTT detects a silent printer within 30 s, reconnects without a key, and only sends pushall', { timeout: 63000 }, async (t) => {
  const mock = await broker();
  const session = new PrinterSession(printer({ accessCode: mock.accessCode }), {
    connect: (options) => mqtt.connect({ ...options, port: mock.port })
  });
  t.after(async () => { await session.stop(); await mock.stop(); });
  session.start();
  await until(() => session.view().freshness === 'live');
  const started = performance.now();
  mock.mute(true);
  await until(() => session.view().link === 'offline', 30000);
  t.diagnostic(`Silent TCP with MQTT keepalive: offline in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  assert.equal(session.view().progress, undefined);
  const recovery = performance.now();
  mock.mute(false);
  await until(() => session.view().freshness === 'live', 30000);
  t.diagnostic(`MQTT telemetry recovered in ${((performance.now() - recovery) / 1000).toFixed(1)} s`);
  assert.equal(mock.metrics.accepted, 2);
  assert.equal(mock.metrics.peak, 1);
  assert.equal(mock.metrics.protocolOk, true);
  assert.deepEqual(mock.requests.map((item) => item.pushing.sequence_id), ['1', '2']);
  mock.emit('bad json');
  mock.emit({ print: { mc_percent: 0 } });
  await until(() => session.view().progress === 0);
  assert.equal(session.view().nozzle, 219.6);
  await session.stop();
  await until(() => mock.live() === 0);
});

test('real TLS login refusal produces a fixed error code and never sends a state request', async (t) => {
  const mock = await broker();
  const session = new PrinterSession(printer(), {
    connect: (options) => mqtt.connect({ ...options, port: mock.port })
  });
  t.after(async () => { await session.stop(); await mock.stop(); });
  session.start();
  assert.equal(await session.test(), 'auth');
  assert.equal(mock.requests.length, 0);
});

test('cloud MQTT rejects an untrusted certificate and accepts an explicitly trusted local fixture', async (t) => {
  const username = 'u_simulated';
  const mock = await broker({ username });
  const device = { serial: mock.serial, region: 'international', token: mock.accessCode, username };
  const local = (options, extra = {}) => mqtt.connect({ ...options, host: '127.0.0.1', port: mock.port,
    servername: 'Bambu-Deck-Simulator', ...extra });
  const untrusted = new CloudPrinterSession(device, { connect: local });
  const trusted = new CloudPrinterSession(device, { connect: (options) => local(options, { ca: mock.certificate }) });
  t.after(async () => { await untrusted.stop(); await trusted.stop(); await mock.stop(); });
  untrusted.start();
  assert.equal(await untrusted.test(), 'cloudTls');
  assert.equal(mock.metrics.accepted, 0);
  trusted.start();
  assert.equal(await trusted.test(), 'ok');
  assert.equal(mock.metrics.accepted, 1);
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.metrics.protocolOk, true);
});

test('Node 20 HTTPS ignores proxy environment flags and keeps the header value out of debug output', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-cloud-proxy-test-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  let proxy;
  let destination;
  t.after(async () => {
    for (const server of [destination, proxy]) {
      if (server?.listening) await new Promise((resolve) => server.close(resolve));
    }
    rmSync(dir, { force: true, recursive: true });
  });
  const token = 'synthetic-' + process.hrtime.bigint().toString();
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  let proxied = 0;
  let accepted = 0;
  proxy = createHttpServer((_req, res) => {
    proxied += 1;
    res.writeHead(407).end();
  });
  proxy.on('connect', (_req, socket) => { proxied += 1; socket.destroy(); });
  proxy.listen(0, '127.0.0.1');
  destination = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    if (req.headers.authorization === `Bearer ${token}`) accepted += 1;
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  destination.listen(0, 'localhost');
  await Promise.all([once(proxy, 'listening'), once(destination, 'listening')]);
  const api = new URL('../com.ulanzi.bambudeck.ulanziPlugin/plugin/cloud/api.js', import.meta.url).href;
  const script = `import { requestCloudHttps } from ${JSON.stringify(api)};
    const result = await requestCloudHttps(process.env.BAMBU_TEST_DESTINATION, {
      method: 'GET', headers: { Authorization: 'Bearer ' + process.env.BAMBU_TEST_TOKEN }, limit: 1024
    });
    process.stdout.write(String(result.status));`;
  const url = `http://127.0.0.1:${proxy.address().port}`;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 6000,
    env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, NODE_DEBUG: 'http,https',
      NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: url, https_proxy: url, HTTP_PROXY: url, http_proxy: url,
      ALL_PROXY: url, NO_PROXY: '', no_proxy: '', BAMBU_TEST_TOKEN: token,
      BAMBU_TEST_DESTINATION: `https://localhost:${destination.address().port}/simulated` }
  });
  assert.equal(stdout, '200');
  assert.equal(proxied, 0);
  assert.equal(accepted, 1);
  assert.equal(stderr.includes(token), false);
});
