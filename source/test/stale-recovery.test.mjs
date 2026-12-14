import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PrinterState } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/state.js';
import { CloudAccountSession, CloudPrinterSession, LanPrinterSession } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';
import { Controller } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/controller.js';
import { ConfigStore } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/config.js';
import { diagnostics } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/diagnostics.js';
import { actions, displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';
import { uuid } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/host.js';
import { Clock, FakeMqtt, fakeMqtt, flush, frame, printer } from './helpers.mjs';

const idleFrame = {
  print: {
    command: 'push_status',
    msg: 0,
    gcode_state: 'IDLE',
    mc_percent: 0,
    mc_remaining_time: 0,
    nozzle_temper: 26.5,
    nozzle_target_temper: 0,
    bed_temper: 24.0,
    bed_target_temper: 0,
    chamber_temper: 25,
    layer_num: 0,
    total_layer_num: 0,
    fan_gear: 0,
    subtask_name: '',
    print_error: 0
  }
};

class CloudPeer extends FakeMqtt {
  topics = new Set();
  rejectAdditional = false;
  failPublish = false;
  subscribe(topic, _settings, done) {
    this.report = topic;
    const qos = this.rejectAdditional && this.topics.size ? 128 : 0;
    if (qos === 0) this.topics.add(topic);
    done(qos ? { code: qos } : null, [{ topic, qos }], { granted: [qos] });
  }
  unsubscribe(topics, done) {
    for (const topic of topics) this.topics.delete(topic);
    done();
  }
  publish(topic, payload, flags, cb) {
    this.sent.push({ topic, payload: JSON.parse(payload), flags });
    if (typeof cb === 'function') cb(this.failPublish ? new Error('publish failed') : null);
  }
}

class MockHost extends EventEmitter {
  frames = [];
  notices = [];
  state = 'open';
  status() { return { state: this.state, connectedAt: 1, lastMessageAt: 1, lastSendAt: 1 }; }
  setBaseDataIcon(context, image) { this.frames.push({ context, image }); return true; }
  toast(text) { this.notices.push(text); }
  send() { return true; }
  sendToPropertyInspector() {}
}

test('PrinterState updates lastStatusAt on valid unchanged and sparse idle packets while separating lastChangeAt', () => {
  const state = new PrinterState('SIMULATOR001');
  assert.equal(state.merge(idleFrame, 1000, 100), true);
  assert.equal(state.lastStatusAt, 100);
  assert.equal(state.lastChangeAt, 100);
  assert.equal(state.lastMerge.changed, true);

  // Identical idle status report: must refresh lastStatusAt without moving lastChangeAt.
  assert.equal(state.merge(idleFrame, 20000, 20000), true);
  assert.equal(state.lastStatusAt, 20000);
  assert.equal(state.lastChangeAt, 100);
  assert.equal(state.lastMerge.changed, false);

  // Sparse idle push_status with only auxiliary fields (wifi_signal / hms / lights_report).
  assert.equal(state.merge({ print: { command: 'push_status', sequence_id: '7', wifi_signal: '-52dBm' } }, 40000, 40000), true);
  assert.equal(state.lastStatusAt, 40000);
  assert.equal(state.lastChangeAt, 100);

  // Sparse telemetry delta without command key (e.g. lights_report / hms).
  assert.equal(state.merge({ print: { hms: [] } }, 50000, 50000), true);
  assert.equal(state.lastStatusAt, 50000);
  assert.equal(state.lastChangeAt, 100);

  // Non-status frames (info, empty print, control command ack) must NOT update lastStatusAt.
  assert.equal(state.merge({ info: { command: 'get_version' } }, 60000, 60000), false);
  assert.equal(state.merge({ print: {} }, 60000, 60000), false);
  assert.equal(state.merge({ print: { command: 'ledctrl', result: 'SUCCESS' } }, 60000, 60000), false);
  assert.equal(state.lastStatusAt, 50000);

  // Actual value change updates both lastStatusAt and lastChangeAt.
  assert.equal(state.merge({ print: { bed_temper: 45 } }, 70000, 70000), true);
  assert.equal(state.lastStatusAt, 70000);
  assert.equal(state.lastChangeAt, 70000);
  assert.equal(state.lastMerge.changed, true);
});

test('entering stale continues processing MQTT packets and UI signature forces redraw across all 21 actions on recovery', async (t) => {
  const mock = fakeMqtt();
  const host = new MockHost();
  const store = { settings: { mode: 'lan', printers: [printer()], lanActiveId: 'primary', refreshMs: 1000 } };
  const controller = new Controller(host, { store, language: 'zh_CN', sessionFactory: (cfg) => new LanPrinterSession(cfg, mock) });
  t.after(() => controller.stop());

  const contexts = actions.map((id, idx) => ({ uuid: `${uuid}.${id}`, key: `0_${idx}`, actionid: `act-${idx}` }));
  for (const ctx of contexts) controller.receive({ cmd: 'add', ...ctx });

  const [client] = mock.clients;
  client.online();
  // Before any printer status arrives, online key must show waiting (amber), not green online.
  controller.paint();
  const onlineWaiting = Buffer.from(host.frames.findLast(({ context }) => context.uuid.endsWith('.online')).image.split(',')[1], 'base64').toString();
  assert.match(onlineWaiting, /等待数据/);

  // Receive initial idle status.
  client.message(idleFrame);
  await flush();
  controller.paint();
  const liveOnline = Buffer.from(host.frames.findLast(({ context }) => context.uuid.endsWith('.online')).image.split(',')[1], 'base64').toString();
  assert.match(liveOnline, /在线/);
  assert.doesNotMatch(liveOnline, /数据陈旧/);

  // Keep broker pingresp alive while printer goes silent for 60s -> stale.
  for (let i = 0; i < 6; i++) {
    mock.clock.advance(10000);
    client.emit('packetreceive', { cmd: 'pingresp' });
  }
  await flush();
  controller.paint();
  const staleFrames = new Map();
  for (const ctx of contexts) {
    const last = host.frames.findLast(({ context }) => context.actionid === ctx.actionid);
    staleFrames.set(ctx.actionid, Buffer.from(last.image.split(',')[1], 'base64').toString());
  }
  // Every monitoring key displays stale indicator.
  assert.match(staleFrames.get('act-0'), /数据陈旧/);
  assert.match(staleFrames.get('act-9'), /数据陈旧/); // online
  assert.match(staleFrames.get('act-12'), /数据陈旧/); // amsOverview

  // Now printer sends IDENTICAL idle frame (no value change) while stale -> must recover and redraw ALL keys!
  host.frames.length = 0;
  client.message(idleFrame);
  await flush();
  // Microtask-coalesced paint from session 'change' event should have already redrawn without waiting for setTimeout.
  assert.ok(host.frames.length >= 17, `Expected redraw of active keys on stale recovery, got ${host.frames.length}`);
  for (const frameItem of host.frames) {
    const svg = Buffer.from(frameItem.image.split(',')[1], 'base64').toString();
    assert.doesNotMatch(svg, /数据陈旧/);
  }
  assert.equal(controller.registry.get('primary').session.view().freshness, 'live');
  assert.ok(controller.lastUiRefreshAt !== null);

  // Simulator reload / page wake sends setactive(active: true) with unchanged key/options -> must force repaint.
  host.frames.length = 0;
  controller.receive({ cmd: 'setactive', ...contexts[0], active: true });
  assert.equal(host.frames.length, 1);
});

test('LAN and Cloud pushall failure triggers backoff reconnect even when broker pingresp stays healthy', async () => {
  // 1. LAN mode backoff escalation on repeated unanswered pushall while broker responds to pingresp.
  const lanMock = fakeMqtt();
  const lan = new LanPrinterSession(printer(), lanMock);
  lan.start();
  const lanClient0 = lanMock.clients[0];
  lanClient0.online();
  lanClient0.message(idleFrame);

  // 60s -> stale, +10s stale push #1 timeout, +10s stale push #2 timeout -> fail('stale').
  for (let i = 0; i < 8; i++) {
    lanMock.clock.advance(10000);
    lanClient0.emit('packetreceive', { cmd: 'pingresp' });
  }
  assert.equal(lanClient0.ended, true);
  lanMock.clock.advance(3000);
  assert.deepEqual(lan.view(), { link: 'offline' });
  await flush();
  // First LAN backoff is 10s (already advanced 3s above -> 7s more).
  lanMock.clock.advance(7000);
  assert.equal(lanMock.clients.length, 2);
  assert.equal(lan.reconnectCount, 1);
  // Printer recovers on second connection.
  lanMock.clients[1].online();
  lanMock.clock.advance(2000);
  lanMock.clients[1].message(idleFrame);
  assert.equal(lan.view().link, 'online');
  assert.equal(lan.view().freshness, 'live');
  await lan.stop();

  // 2. Cloud mode backoff escalation (30s -> 60s) when broker pingresp continues but printer never answers pushall.
  const cloudClock = new Clock();
  const cloudPeers = [];
  const guard = {};
  const device = { serial: 'CLD001', region: 'cn', username: 'u_test', token: 'tok_secret_value' };
  const cloud = new CloudPrinterSession(device, {
    clock: cloudClock, guard,
    connect: () => { const p = new CloudPeer(); cloudPeers.push(p); return p; }
  });
  cloud.start();
  cloudPeers[0].online();
  cloudPeers[0].message(idleFrame);
  // Advance 180s with broker pingresp every 30s and zero printer messages -> stale at 120s, fail('stale') at ~165s.
  for (let i = 0; i < 6; i++) {
    cloudClock.advance(30000);
    if (!cloudPeers[0].ended) cloudPeers[0].emit('packetreceive', { cmd: 'pingresp' });
  }
  assert.equal(cloudPeers[0].ended, true);
  assert.equal(cloud.view().link, 'offline');
  await flush();
  // Reconnects after 30s cloud backoff (failed at ~165s -> retry at ~195s; clock is at 180s).
  cloudClock.advance(16000);
  assert.equal(cloudPeers.length, 2);
  assert.equal(cloud.reconnectCount, 1);
  // Second session also receives no printer data -> escalates to 60s cloud backoff (failures NOT reset on stale).
  cloudPeers[1].online();
  for (let i = 0; i < 6; i++) {
    cloudClock.advance(30000);
    if (!cloudPeers[1].ended) cloudPeers[1].emit('packetreceive', { cmd: 'pingresp' });
  }
  assert.equal(cloudPeers[1].ended, true);
  await flush();
  // 30s is not enough for 2nd backoff (60s).
  const beforeSecondRetry = cloudPeers.length;
  cloudClock.advance(30000);
  assert.equal(cloudPeers.length, beforeSecondRetry);
  cloudClock.advance(35000);
  assert.equal(cloudPeers.length, beforeSecondRetry + 1);
  assert.equal(cloud.reconnectCount, 2);
  await cloud.stop();
});

test('CloudAccountSession isolates offline printer from live printer, paces multi-printer pushall, and handles single-topic switch', async (t) => {
  const clock = new Clock();
  const peer = new CloudPeer();
  const guard = {};
  const printers = [
    { serial: 'CLDA01', region: 'cn', username: 'u_multi', token: 'tok_multi_secret' },
    { serial: 'CLDB02', region: 'cn', username: 'u_multi', token: 'tok_multi_secret' }
  ];
  const session = new CloudAccountSession(printers[0], { connect: () => peer, clock, guard });
  t.after(() => session.stop());
  session.update(printers, 'CLDA01');
  session.start();
  peer.online();

  // Printer A gets initial pushall at 2s; Printer B gets initial pushall 5s later (NOT blocked for 5 minutes!).
  clock.advance(2000);
  assert.equal(peer.sent.length, 1);
  assert.equal(peer.sent[0].topic, 'device/CLDA01/request');
  clock.advance(5000);
  assert.equal(peer.sent.length, 2);
  assert.equal(peer.sent[1].topic, 'device/CLDB02/request');

  const repA = session.reports.get('CLDA01');
  const repB = session.reports.get('CLDB02');

  // Printer A stays actively printing, while Printer B never responds.
  for (let i = 0; i < 18; i++) {
    clock.advance(10000);
    peer.emit('packetreceive', { cmd: 'pingresp' });
    peer.message({ print: { gcode_state: 'RUNNING', mc_percent: Math.min(99, i * 5) } }, 'device/CLDA01/report');
  }
  // Printer A must remain live on the SAME socket, while Printer B transitions to offline (not falsely online).
  assert.equal(peer.ended, undefined);
  assert.equal(repA.view().link, 'online');
  assert.equal(repA.view().freshness, 'live');
  assert.equal(repB.view().link, 'offline');
  // While printing, Printer A did NOT receive unnecessary periodic pushalls.
  const pushallsForA = peer.sent.filter(({ topic }) => topic === 'device/CLDA01/request');
  assert.equal(pushallsForA.length, 1);

  // Printer B comes back online and replies -> immediately recovers to live!
  peer.message(idleFrame, 'device/CLDB02/report');
  assert.equal(repB.view().link, 'online');
  assert.equal(repB.view().freshness, 'live');
});

test('2.5-hour simulated soak test: idle, printing, finish, network drop/recovery, multi-printer switch, and sanitized diagnostics', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-soak-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const diagnostic = diagnostics(dir);

  const clock = new Clock();
  const cloudPeers = [];
  const guard = {};
  const secretToken = 'secret_token_9f8e7d6c5b4a3210';
  const secretCode = 'A1B2C3D4';
  const cloudPrinters = [
    { serial: 'SOAKCLD01', region: 'cn', username: 'u_soak_secret', token: secretToken },
    { serial: 'SOAKCLD02', region: 'cn', username: 'u_soak_secret', token: secretToken }
  ];

  // Auto-responding simulated cloud broker peer that answers pushall when printer is online.
  let printer1Online = true;
  let printer2Online = true;
  let printer1State = idleFrame;
  let printer2State = { print: { command: 'push_status', gcode_state: 'IDLE', nozzle_temper: 25, bed_temper: 24 } };

  const cloudSession = new CloudAccountSession(cloudPrinters[0], {
    clock, guard,
    connect: () => {
      const peer = new CloudPeer();
      const origPublish = peer.publish.bind(peer);
      peer.publish = (topic, payload, flags, cb) => {
        origPublish(topic, payload, flags, cb);
        if (topic === 'device/SOAKCLD01/request' && printer1Online) {
          clock.setTimeout(() => { if (!peer.ended) peer.message(printer1State, 'device/SOAKCLD01/report'); }, 250);
        }
        if (topic === 'device/SOAKCLD02/request' && printer2Online) {
          clock.setTimeout(() => { if (!peer.ended) peer.message(printer2State, 'device/SOAKCLD02/report'); }, 250);
        }
      };
      cloudPeers.push(peer);
      return peer;
    }
  });
  cloudSession.on('diagnostic', diagnostic);
  cloudSession.update(cloudPrinters, 'SOAKCLD01');
  cloudSession.start();
  t.after(() => cloudSession.stop());

  // Also run a LAN session over the full 2.5-hour soak alongside Cloud.
  const lanPeers = [];
  let lanOnline = true;
  const lanSession = new LanPrinterSession(printer({ serial: 'SOAKLAN01', accessCode: secretCode }), {
    clock,
    connect: () => {
      const peer = new CloudPeer();
      const origPublish = peer.publish.bind(peer);
      peer.publish = (topic, payload, flags, cb) => {
        origPublish(topic, payload, flags, cb);
        if (lanOnline) {
          clock.setTimeout(() => { if (!peer.ended) peer.message(idleFrame); }, 100);
        }
      };
      lanPeers.push(peer);
      return peer;
    }
  });
  lanSession.on('diagnostic', diagnostic);
  lanSession.start();
  t.after(() => lanSession.stop());

  cloudPeers[0].online();
  lanPeers[0].online();

  let finishedEvents = 0;
  cloudSession.on('finished', () => { finishedEvents += 1; });

  let lastCloudPing = 0;
  let lastLanPing = 0;
  const stepPing = (ms) => {
    const step = 5000;
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      clock.advance(Math.min(step, ms - elapsed));
      const cp = cloudPeers.at(-1);
      if (cp && !cp.ended && cp.connected && clock.now() - lastCloudPing >= 30000) {
        lastCloudPing = clock.now();
        cp.emit('packetreceive', { cmd: 'pingresp' });
      }
      const lp = lanPeers.at(-1);
      if (lp && !lp.ended && lp.connected && clock.now() - lastLanPing >= 10000) {
        lastLanPing = clock.now();
        lp.emit('packetreceive', { cmd: 'pingresp' });
      }
    }
  };

  // Phase 1 (0 - 60 min): Long idle soak (both Cloud & LAN stay live without entering stale!).
  let staleGlitchesInPhase1 = 0;
  for (let min = 0; min < 60; min++) {
    stepPing(60000);
    if (cloudSession.reports.get('SOAKCLD01').view().freshness !== 'live') staleGlitchesInPhase1++;
    if (cloudSession.reports.get('SOAKCLD02').view().freshness !== 'live') staleGlitchesInPhase1++;
    if (lanSession.view().freshness !== 'live') staleGlitchesInPhase1++;
  }
  assert.equal(staleGlitchesInPhase1, 0, 'Idle printers must never falsely enter stale over 60 minutes');

  // Phase 2 (60 - 80 min): Active print job on Cloud Printer 1 -> Finish!
  const activePeer = cloudPeers.at(-1);
  for (let pct = 5; pct <= 100; pct += 5) {
    printer1State = { print: { command: 'push_status', gcode_state: 'RUNNING', mc_percent: pct, mc_remaining_time: 20 - Math.floor(pct / 5), nozzle_temper: 220, bed_temper: 60 } };
    activePeer.message(printer1State, 'device/SOAKCLD01/report');
    stepPing(60000);
    assert.equal(cloudSession.reports.get('SOAKCLD01').view().freshness, 'live');
    assert.equal(cloudSession.reports.get('SOAKCLD01').view().progress, pct);
  }
  printer1State = { print: { command: 'push_status', gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, nozzle_temper: 40, bed_temper: 30 } };
  activePeer.message(printer1State, 'device/SOAKCLD01/report');
  assert.equal(finishedEvents, 1);

  // Phase 3 (80 - 95 min): Temporary network disconnect & automatic reconnect recovery (both Cloud & LAN).
  const cloudCountBeforeDrop = cloudPeers.length;
  const lanCountBeforeDrop = lanPeers.length;
  cloudPeers.at(-1).emit('close');
  lanPeers.at(-1).emit('close');
  await flush();
  stepPing(10000);
  // LAN reconnects after 10s
  assert.equal(lanPeers.length, lanCountBeforeDrop + 1);
  lanPeers.at(-1).online();
  stepPing(20000);
  // Cloud reconnects after 30s
  assert.equal(cloudPeers.length, cloudCountBeforeDrop + 1);
  cloudPeers.at(-1).online();
  stepPing(60000 * 14 + 30000);
  assert.equal(cloudSession.reports.get('SOAKCLD01').view().freshness, 'live');
  assert.equal(lanSession.view().freshness, 'live');
  assert.ok(cloudSession.reconnectCount >= 1);
  assert.ok(lanSession.reconnectCount >= 1);

  // Phase 4 (95 - 105 min): Multi-printer switch & temporary silent printer -> stale -> auto-recovery, plus offline probe recovery!
  cloudSession.update(cloudPrinters, 'SOAKCLD02');
  // Seed a fresh status right now so stale timing starts cleanly from t=0.
  cloudPeers.at(-1).message(printer2State, 'device/SOAKCLD02/report');
  printer2Online = false;
  // Wait 125s so Printer 2 enters stale while Printer 1 stays live.
  stepPing(125000);
  assert.equal(cloudSession.reports.get('SOAKCLD01').view().freshness, 'live');
  assert.equal(cloudSession.reports.get('SOAKCLD02').view().freshness, 'stale');
  // Restore Printer 2 -> next recovery pushall brings it back to live!
  printer2Online = true;
  stepPing(40000);
  assert.equal(cloudSession.reports.get('SOAKCLD02').view().freshness, 'live');
  // Now keep Printer 2 silent past 2 recovery pushall timeouts -> transitions to offline without dropping Printer 1, then recovers via probe!
  printer2Online = false;
  stepPing(180000);
  assert.equal(cloudSession.reports.get('SOAKCLD01').view().freshness, 'live');
  assert.equal(cloudSession.reports.get('SOAKCLD02').view().link, 'offline');
  printer2Online = true;
  stepPing(60000);
  assert.equal(cloudSession.reports.get('SOAKCLD02').view().link, 'online');
  assert.equal(cloudSession.reports.get('SOAKCLD02').view().freshness, 'live');
  cloudSession.update(cloudPrinters, 'SOAKCLD01');
  stepPing(60000 * 3 + 15000);

  // Phase 5 (105 - 150 min): Post-finish long idle soak (45 min more, total 150 min = 2.5 hours!).
  printer1State = idleFrame;
  for (let min = 0; min < 45; min++) {
    stepPing(60000);
    assert.equal(cloudSession.reports.get('SOAKCLD01').view().freshness, 'live');
    assert.equal(cloudSession.reports.get('SOAKCLD02').view().freshness, 'live');
    assert.equal(lanSession.view().freshness, 'live');
  }
  assert.ok(clock.now() >= 2.5 * 3600 * 1000, 'Simulated soak must exceed 2 hours (2.5 hours)');
  assert.equal(finishedEvents, 1, 'No duplicate finish events during post-finish idle');

  // Verify Controller periodic health diagnostics include UI refresh time & host state, and NO secrets leak.
  const host = new MockHost();
  const store = new ConfigStore(dir);
  const ctrl = new Controller(host, { store, diagnostic, healthIntervalMs: 1 });
  t.after(() => ctrl.stop());
  ctrl.receive({ cmd: 'add', uuid: `${uuid}.progress`, key: '0_0', actionid: 'h0' });
  ctrl.paint();
  const healthDetail = { ...cloudSession.reports.get('SOAKCLD01').diagnosticSnapshot({ deviceIndex: 0 }), hostState: ctrl.hostState(), lastUiRefreshAt: ctrl.lastUiRefreshIso() };
  diagnostic('telemetry.health', healthDetail);

  const log = readFileSync(join(dir, 'diagnostics.log'), 'utf8');
  for (const secret of [secretToken, secretCode, 'SOAKCLD01', 'SOAKCLD02', 'SOAKLAN01', 'u_soak_secret']) {
    assert.equal(log.includes(secret), false, `Secret leaked into diagnostics.log: ${secret}`);
  }
  assert.match(log, /pushall\.request/);
  assert.match(log, /pushall\.result/);
  assert.match(log, /mqtt\.autoReconnect/);
  assert.match(log, /telemetry\.stale/);
  assert.match(log, /telemetry\.recovered/);
  assert.match(log, /telemetry\.health/);
  const healthLine = log.trim().split('\n').findLast((line) => line.includes('telemetry.health'));
  const parsed = JSON.parse(healthLine.slice(healthLine.indexOf('{')));
  assert.equal(parsed.mqttState, 'subscribed');
  assert.equal(parsed.hostState, 'open');
  assert.equal(parsed.printerOnline, true);
  assert.equal(parsed.printerState, 'idle');
  assert.equal(parsed.subscription, 'granted');
  assert.ok(parsed.lastHeartbeatAt !== null);
  assert.ok(parsed.lastStatusAt !== null);
  assert.ok(parsed.lastChangeAt !== null);
  assert.ok(parsed.lastUiRefreshAt !== null);
  assert.equal(typeof parsed.staleDurationMs, 'number');
  assert.ok(parsed.reconnectCount >= 1);
  assert.equal(parsed.result, 'ok');
});

test('Controller timer survives unexpected paint errors and stays active across long background operation', async (t) => {
  const host = new MockHost();
  let calls = 0;
  let throwOnce = true;
  host.setBaseDataIcon = (ctx, img) => {
    calls += 1;
    if (throwOnce) {
      throwOnce = false;
      throw new Error('transient host glitch');
    }
    host.frames.push({ context: ctx, image: img });
    return true;
  };
  const store = { settings: { mode: 'lan', printers: [], refreshMs: 25 } };
  const controller = new Controller(host, { store });
  t.after(() => controller.stop());
  try {
    controller.receive({ cmd: 'add', uuid: `${uuid}.progress`, key: '0_0', actionid: 'bg-0' });
  } catch {
    // Initial synchronous paint threw once; schedule() must already be armed.
  }
  assert.ok(controller.timer !== null, 'Timer must remain scheduled after error');
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.ok(calls >= 2 && host.frames.length >= 1, 'Background timer recovered and continued painting');
});

test('publish error callback counts toward failure recovery and single-topic switch gets prompt pushall', async (t) => {
  const clock = new Clock();
  const peers = [];
  const guard = {};
  const printers = [
    { serial: 'FALLBK01', region: 'cn', username: 'u_fb', token: 'tok_fb_secret' },
    { serial: 'FALLBK02', region: 'cn', username: 'u_fb', token: 'tok_fb_secret' }
  ];
  const session = new CloudAccountSession(printers[0], {
    clock, guard,
    connect: () => {
      const p = new CloudPeer();
      p.rejectAdditional = true;
      peers.push(p);
      return p;
    }
  });
  t.after(() => session.stop());
  session.update(printers, 'FALLBK01');
  session.start();
  peers[0].online();
  clock.advance(2000);
  assert.equal(peers[0].sent.length, 1);
  peers[0].message(idleFrame, 'device/FALLBK01/report');

  // Switch to Printer 2 in single-topic fallback: must get pushall after minPushGap (5s), NOT 5 minutes!
  session.update(printers, 'FALLBK02');
  clock.advance(5000);
  assert.equal(peers[0].sent.length, 2);
  assert.equal(peers[0].sent[1].topic, 'device/FALLBK02/request');
  peers[0].message(idleFrame, 'device/FALLBK02/report');
  assert.equal(session.reports.get('FALLBK02').view().freshness, 'live');

  const events = [];
  session.on('diagnostic', (event, detail) => events.push({ event, detail }));
  // Now simulate publish callback failing on stale recovery -> triggers reconnect without hanging.
  peers[0].failPublish = true;
  for (let i = 0; i < 6; i++) {
    clock.advance(30000);
    if (!peers[0].ended) peers[0].emit('packetreceive', { cmd: 'pingresp' });
  }
  assert.equal(peers[0].ended, true);
  assert.ok(events.some((e) => e.event === 'pushall.result' && e.detail?.result === 'publishError'));
  assert.ok(events.some((e) => e.event === 'mqtt.failed.stale'));
});
