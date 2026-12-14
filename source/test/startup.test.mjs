import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'node:net';
import { Controller } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/controller.js';
import { ConfigStore } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/config.js';
import { diagnostics } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/diagnostics.js';
import { Host, uuid } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/host.js';
import { until } from './helpers.mjs';

const context = { uuid: uuid + '.progress', key: '0_0', actionid: 'test1' };
const cloudKey = randomUUID();
const initial = { mode: 'cloud', cloud: { region: 'international', key: cloudKey } };
const record = { region: 'international', id: cloudKey, token: randomUUID() };
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bd-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function setup(t, options = {}) {
  const host = new EventEmitter();
  const requests = [], replies = [], events = [];
  host.send = data => Boolean(requests.push(data));
  host.sendToPropertyInspector = (_, payload) => Boolean(replies.push(payload));
  host.setBaseDataIcon = () => true;
  const store = new ConfigStore(folder(t));
  if (options.cloud) store.save(initial);
  const controller = new Controller(host, { store, diagnostic: (event, data) => events.push([event, data]),
    actionWait: 10, settingsWait: [12,12,12], key: { publicKey: {} }, ...options });
  t.after(() => controller.stop());
  const send = (cmd, data) => host.emit('message', { cmd, ...context, ...data });
  const load = () => send('sendToPlugin', { payload: { type: 'load', studioLanguage: 'de-DE', loadId: 42 } });
  const instance = () => [...controller.instances.values()][0];
  host.emit('connect');
  return { controller, host, send, requests, events, replies, instance, load };
}

test('no action, then PI only, bounded getSettings and late recovery', async t => {
  const { events, requests, replies, send, instance, load } = setup(t);
  await wait(25);
  assert.ok(events.some(([name, d]) => name === 'init.timeout' && d.stage === 'actions'));
  assert.equal(requests.length, 0);
  load();
  assert.equal(replies[0].language, 'de_DE');
  assert.equal(replies[0].loadId, 42);
  assert.equal(requests[0].cmd, 'getSettings');
  send('add');
  send('add');
  send('setactive', { active: true });
  await until(() => events.filter(([e, d]) => e === 'init.timeout' && d.stage === 'settings').length === 3);
  await wait(30);
  assert.equal(requests.length, 3);
  send('didReceiveSettings', { settings: { printerId: 'saved' } });
  send('add', { settings: { printerId: '' } });
  assert.equal(instance().options.printerId, 'saved');
  assert.equal(replies.at(-1).type, 'options');
  assert.equal(events.filter(([name]) => name === 'init.recovered').length, 2);
});

test('inactive, activation before add, duplicate events, move, delayed clear and removed context', async t => {
  const { send, requests, instance, load } = setup(t);
  send('setactive', { active: false });
  send('add');
  load();
  assert.equal(requests.length, 0);
  send('setactive', { active: true });
  send('setactive', { active: true });
  assert.equal(requests.length, 1);
  send('add', { key: '2_2' });
  send('clear', { param: [context] });
  send('didReceiveSettings', { settings: { unit: 5 } });
  assert.equal(instance().context.key, '2_2');
  assert.equal(instance().options.unit, undefined);
  send('clear', { param: [{ ...context, key: '2_2' }] });
  send('didReceiveSettings', { key: '2_2', settings: { unit: 5 } });
  load();
  await wait(50);
  assert.equal(instance(), undefined);
  assert.equal(requests.length, 2);
});

test('settings before add, delayed reply after local save, first icon retry', t => {
  const { events, send, requests, host, instance } = setup(t);
  host.setBaseDataIcon = () => false;
  send('didReceiveSettings', { param: { settings: { tray: 3 } } });
  host.setBaseDataIcon = () => true;
  send('add');
  assert.ok(events.some(([name,d]) => name === 'icon.first' && d.result === 'failed'));
  assert.ok(events.some(([name,d]) => name === 'init.recovered' && d.stage === 'icon'));
  assert.equal(instance().options.tray, 3);
  assert.equal(requests.length, 0);
  send('sendToPlugin', { payload: { type: 'action.save', options: { tray: 4 } } });
  send('didReceiveSettings', { settings: { tray: 3 } });
  assert.equal(instance().options.tray, 4);
});

test('local config replies immediately during vault timeout, transient retry, offline discovery only once', async t => {
  let reads = 0, calls = 0, release;
  const api = { devices: async () => { calls++; throw new Error('offline'); } };
  const vault = { read: () => ++reads === 1 ? new Promise(resolve => { release = resolve; }) : record };
  const { load, replies, controller, events } = setup(t, { cloud: { api, vault, restoreTimeout: 25 } });
  const before = readFileSync(controller.store.file);
  load();
  load();
  assert.equal(replies[0].cloud.status, 'cloudLoading');
  assert.equal(replies[0].mode, 'cloud');
  await controller.cloud.initialize();
  release(null);
  await controller.cloud.discovery;
  assert.equal(reads, 2);
  assert.equal(calls, 1);
  assert.equal(controller.cloud.record, record);
  assert.deepEqual(readFileSync(controller.store.file), before);
  assert.ok(!JSON.stringify([events,replies]).includes(record.token));
});

test('two blocked vault reads terminate, shutdown cancels pending reads', async t => {
  const cloud = { vault: { read: () => new Promise(() => {}) }, restoreTimeout: 15 };
  const a = setup(t, { cloud });
  await a.controller.cloud.initialize();
  assert.equal(a.controller.cloud.currentStatus(), 'cloudVault');
  assert.equal(a.events.filter(([e]) => e === 'init.timeout').filter(([,d])=>d.stage === 'credentials').length, 2);
  cloud.vault.read = async () => record;
  a.controller.cloud.api = {};
  a.send('sendToPlugin', { payload: { type: 'load', retryRead: true, attempt: 1 } });
  await a.controller.cloud.initialize();
  assert.equal(a.controller.cloud.currentStatus(), 'cloudSignedIn');
  const b = setup(t, { cloud: { vault: { read: () => new Promise(() => {}) }, restoreTimeout: 60000 } });
  await b.controller.stop();
  assert.ok(b.events.some(([name]) => name === 'init.cancelled'));
});

test('malformed config stays intact, repaired file recovers on retry', t => {
  const dir = folder(t);
  const file = join(dir, 'settings.json');
  writeFileSync(file, '{');
  const { load, replies } = setup(t, { store: new ConfigStore(dir) });
  load();
  assert.equal(replies[0].loadError, true);
  assert.equal(readFileSync(file,'utf8'), '{');
  writeFileSync(file, JSON.stringify({ schemaVersion: 2, refreshMs: 3000 }));
  load();
  assert.equal(replies[1].loadError, false);
  assert.equal(replies[1].refreshMs, 3000);
});

test('startup diagnostics use a field whitelist, unique sessions and existing rotation', t => {
  const dir = folder(t);
  const file = join(dir, 'diagnostics.log');
  writeFileSync(file, 'x'.repeat(256 * 1024));
  const secret = randomUUID();
  for (const rawLanguage of ['zh-Hant-TW', secret]) {
    diagnostics(dir)('plugin.started', { token: secret, account: secret, rawLanguage, stage: secret, result: secret, settings: { secret } });
  }
  const log = readFileSync(file, 'utf8');
  assert.ok(!log.includes(secret));
  assert.equal(readFileSync(join(dir, 'diagnostics.previous.log')).length, 256 * 1024);
  const [a,b] = log.trim().split('\n').map(line => JSON.parse(line.split(' plugin.started ')[1]));
  assert.notEqual(a.sessionId, b.sessionId);
  assert.equal(a.rawLanguage, 'zh-Hant-TW');
  assert.equal(b.rawLanguage, 'unknown');
});

test('unavailable Studio socket fails after three attempts', {timeout: 6000}, async t => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  const events = [];
  const host = new Host('127.0.0.1', port, event => events.push(event));
  t.after(() => host.close());
  await once(host, 'disconnect');
  assert.equal(events.filter(e => e === 'host.connecting').length, 3);
  assert.equal(events.at(-1), 'init.failed');
});

test('a new key with an empty SDK reply stops retries and keeps its add parameters', async t => {
  const { send, instance, requests, events } = setup(t);
  send('add', { param: { tray: 2 } });
  send('didReceiveSettings');
  await wait(60);
  assert.equal(requests.length, 1);
  assert.equal(instance().options.tray, 2);
  assert.ok(events.some(([name,d]) => name === 'settings.received' && d.result === 'empty'));
});
