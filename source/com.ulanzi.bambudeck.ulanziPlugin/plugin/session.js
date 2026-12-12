import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import mqtt from 'mqtt';
import { PrinterState } from './state.js';
import { brokerFor, cloudMqttPort } from './cloud/routes.js';
import { requestEnvironment } from './cloud/trace.js';

export const timing = Object.freeze({
  keepalive: 10, connect: 5000, subscribe: 5000, packetTimeout: 20000, offlineGrace: 3000,
  initialPush: 2000, firstDataRetry: 10000, periodicPush: 30000, stale: 60000,
  pushResponseTimeout: 10000, maxPushFailures: 2, minPushGap: 0,
  offlineProbe: 20000, test: 11000, stable: 30000, tick: 500
});

export const cloudTiming = Object.freeze({
  ...timing, keepalive: 30, connect: 10000, subscribe: 10000, packetTimeout: 50000,
  firstDataRetry: 30000, periodicPush: 90000, stale: 120000,
  pushResponseTimeout: 15000, maxPushFailures: 2, minPushGap: 5000,
  test: 18000
});

const time = { now: () => performance.now(), wall: Date.now, setTimeout, clearTimeout };
const networkErrors = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENETDOWN', 'ENOTFOUND', 'EPIPE', 'ENETRESET'
]);
const cloudBackoffMs = [30000, 60000, 120000, 300000];
const iso = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

class PrinterSession extends EventEmitter {
  constructor(printer, { connect = mqtt.connect, clock = time, schedule = timing } = {}) {
    super();
    this.printer = printer;
    this.connect = connect;
    this.clock = clock;
    this.schedule = schedule;
    this.reportTopic = `device/${printer.serial}/report`;
    this.requestTopic = `device/${printer.serial}/request`;
    this.clientId = `BambuDeck_${randomBytes(6).toString('hex')}`;
    this.sequence = 0;
    this.failures = 0;
    this.reconnectCount = 0;
    this.autoReconnectPending = false;
    this.running = false;
    this.readyAt = null;
    this.connectedAt = null;
    this.offlineAt = null;
    this.lastHeartbeatAt = null;
    this.lastHeartbeatWall = null;
    this.waiters = new Set();
    this.resetData();
  }

  get mode() {
    return 'lan';
  }

  get subscriptionState() {
    return this.readyAt !== null ? 'lan' : 'pending';
  }

  mqttState() {
    if (this.terminal) return 'suspended';
    if (this.closing) return 'closing';
    if (!this.client) return 'disconnected';
    if (this.readyAt !== null) return 'subscribed';
    if (this.connectedAt !== null) return 'connected';
    return 'connecting';
  }

  resetData() {
    this.state = new PrinterState(this.printer.serial);
    this.lastPacket = null;
    this.lastPrint = null;
    this.lastPush = null;
    this.lastPushWall = null;
    this.lastPushTrigger = null;
    this.lastPushResult = 'none';
    this.pendingPush = null;
    this.pushFailures = 0;
    this.stalePushFailures = 0;
    this.staleReported = false;
    this.staleSince = null;
    this.lastPhase = undefined;
  }

  diagnosticSnapshot(extra = {}) {
    const now = this.clock.now();
    const view = this.view();
    const staleDurationMs = this.staleSince !== null
      ? Math.max(0, Math.round(now - this.staleSince))
      : this.readyAt !== null ? this.state.staleDuration(now, { readyAt: this.readyAt, staleMs: this.schedule.stale }) : 0;
    return {
      mode: this.mode,
      mqttState: this.mqttState(),
      link: view.link,
      freshness: view.freshness ?? 'none',
      printerOnline: view.link === 'online' && view.freshness === 'live',
      printerState: this.state.snapshot().phase ?? 'unknown',
      subscription: this.subscriptionState,
      lastHeartbeatAt: iso(this.lastHeartbeatWall),
      lastStatusAt: iso(this.state.lastStatusWall),
      lastChangeAt: iso(this.state.lastChangeWall),
      staleDurationMs,
      pushallResult: this.lastPushResult,
      pushallTrigger: this.lastPushTrigger ?? undefined,
      pushFailures: this.pushFailures,
      reconnectCount: this.reconnectCount,
      ...extra
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.offlineAt = null;
    this.open();
    this.pulse();
  }

  open() {
    if (!this.running || this.client || this.closing || !this.mayConnect()) return;
    const autoReconnect = this.autoReconnectPending;
    this.autoReconnectPending = false;
    if (autoReconnect) this.reconnectCount += 1;
    this.retryAt = null;
    this.startAt = this.clock.now();
    this.connectedAt = null;
    this.readyAt = null;
    this.lastPush = null;
    this.pendingPush = null;
    this.pushFailures = 0;
    this.stalePushFailures = 0;
    this.staleReported = false;
    this.staleSince = null;
    this.failure = null;
    this.failureCode = null;
    this.emit('diagnostic', 'mqtt.connecting', this.diagnosticSnapshot());
    if (autoReconnect) this.emit('diagnostic', 'mqtt.autoReconnect', this.diagnosticSnapshot());
    try {
      const client = this.connect({
        protocol: 'mqtts', port: cloudMqttPort, protocolVersion: 4, clientId: this.clientId, clean: true,
        ...this.mqttOptions(),
        keepalive: this.schedule.keepalive, reschedulePings: false,
        connectTimeout: this.schedule.connect, reconnectPeriod: 0,
        queueQoSZero: false, resubscribe: false, log: () => {}
      });
      this.client = client;
      client.on('error', (error) => {
        if (this.client !== client || this.failure) return;
        this.failure = this.classify(error);
        this.fail(this.failure, client, error?.code);
      });
      client.on('close', () => {
        if (this.client === client) this.fail(this.failure ?? 'transport', client);
      });
      client.on('packetreceive', (packet) => {
        if (this.client !== client) return;
        const now = this.clock.now();
        this.lastPacket = now;
        if (packet?.cmd === 'pingresp') {
          this.lastHeartbeatAt = now;
          this.lastHeartbeatWall = this.clock.wall();
        }
      });
      client.on('connect', () => {
        if (this.client !== client) return;
        this.connectedAt = this.clock.now();
        this.noteCloud('connect', 'accepted', 0);
        this.subscribeClient(client);
      });
      client.on('message', (topic, bytes, packet) => {
        if (this.client !== client || packet?.retain) return;
        this.receiveTopic(topic, bytes);
      });
    } catch (error) {
      this.fail(this.classify(error), this.client, error?.code);
    }
  }

  subscribeClient(client) {
    client.subscribe(this.reportTopic, { qos: 0 }, (error, grants) => {
      if (this.client !== client) return;
      if (error || grants?.[0]?.qos !== 0) return this.fail('subscription', client, grants?.[0]?.qos ?? error?.code);
      this.readyAt = this.clock.now();
      this.noteCloud('subscribe', 'accepted', 0);
      this.emit('diagnostic', 'mqtt.subscribed', this.diagnosticSnapshot());
      this.emit('change');
    });
  }

  receiveTopic(topic, bytes) {
    if (topic === this.reportTopic) this.receive(bytes);
  }

  mayConnect() {
    return true;
  }

  noteCloud() {
    // Transport-level diagnostic details only apply to cloud sessions.
  }

  classify(error) {
    if ([4, 5, 134, 135].includes(error?.code)) return 'auth';
    return networkErrors.has(error?.code) || error?.message === 'connack timeout' ? 'unreachable' : 'transport';
  }

  resultFor(reason) {
    return reason;
  }

  receive(bytes) {
    let frame;
    try {
      frame = JSON.parse(bytes.toString('utf8'));
    } catch {
      return false;
    }
    const now = this.clock.now();
    const wall = this.clock.wall();
    if (!this.state.merge(frame, wall, now)) return false;

    const wasWaiting = this.lastPrint === null;
    const wasStale = this.staleReported;
    const staleDurationMs = this.staleSince !== null ? Math.max(0, Math.round(now - this.staleSince)) : 0;
    const pending = this.pendingPush;
    this.lastPrint = now;
    this.staleReported = false;
    this.staleSince = null;
    this.pendingPush = null;
    this.pushFailures = 0;
    this.stalePushFailures = 0;
    this.failures = 0;
    if (this.guard) this.guard.rateAttempts = 0;

    if (pending) {
      this.lastPushResult = 'ok';
      if (pending.trigger !== 'periodic' || this.mode === 'cloud' || wasStale) {
        this.emit('diagnostic', 'pushall.result', this.diagnosticSnapshot({
          result: 'ok', trigger: pending.trigger, latencyMs: Math.max(0, Math.round(now - pending.sentAt)),
          staleDurationMs
        }));
      }
    }
    if (wasStale) {
      this.emit('diagnostic', 'telemetry.recovered', this.diagnosticSnapshot({ staleDurationMs }));
    }
    if (wasWaiting || wasStale) {
      this.emit('diagnostic', 'telemetry.live', this.diagnosticSnapshot());
    }

    const phase = this.state.values.phase;
    const completed = phase === 'finished' && this.lastPhase && this.lastPhase !== 'finished'
      && this.lastPhase !== 'unknown';
    if (phase) this.lastPhase = phase;
    if (completed) {
      this.emit('diagnostic', 'telemetry.finished', this.diagnosticSnapshot());
      this.emit('finished');
    }
    if (this.testRequested) this.finishTests('ok');
    if (wasWaiting || wasStale || this.state.lastMerge.changed) this.emit('change');
    return true;
  }

  requestPushall(trigger = 'periodic') {
    if (this.readyAt === null || !this.client?.connected) return false;
    const seq = String(++this.sequence);
    const now = this.clock.now();
    const wall = this.clock.wall();
    this.lastPush = now;
    this.lastPushWall = wall;
    this.lastPushTrigger = trigger;
    this.lastPushResult = 'pending';
    this.pendingPush = { seq, trigger, sentAt: now, sentWall: wall };
    if (trigger !== 'periodic' || this.mode === 'cloud') {
      this.emit('diagnostic', 'pushall.request', this.diagnosticSnapshot({ trigger, seq: Number(seq) }));
    }
    const payload = JSON.stringify({
      pushing: { sequence_id: seq, command: 'pushall', version: 1, push_target: 1 }
    });
    try {
      this.client.publish(this.requestTopic, payload, { qos: 0, retain: false }, (error) => {
        if (error && this.pendingPush?.seq === seq) this.onPushFailure('publishError', this.clock.now());
      });
      return true;
    } catch {
      this.onPushFailure('publishError', now);
      return false;
    }
  }

  onPushFailure(result, now) {
    const pending = this.pendingPush;
    if (!pending) return;
    this.pendingPush = null;
    this.lastPushResult = result;
    this.pushFailures += 1;
    const stale = this.readyAt !== null && this.state.freshness(now, { readyAt: this.readyAt, staleMs: this.schedule.stale }) === 'stale';
    if (stale || pending.trigger === 'stale' || result === 'publishError') {
      this.stalePushFailures += 1;
    }
    this.emit('diagnostic', 'pushall.result', this.diagnosticSnapshot({
      result, trigger: pending.trigger, latencyMs: Math.max(0, Math.round(now - pending.sentAt))
    }));
  }

  fail(reason, client = this.client, code) {
    const now = this.clock.now();
    if (this.connectedAt !== null && reason !== 'stale' && now - this.connectedAt >= this.schedule.stable) {
      this.failures = 0;
    }
    this.failures += 1;
    const delay = this.retryDelay(reason);
    this.retryAt = delay === null ? null : now + delay;
    this.autoReconnectPending = delay !== null;
    this.offlineAt ??= now;
    this.failure = reason;
    this.failureCode = code;
    const stage = this.connectedAt === null ? 'connect' : this.readyAt === null ? 'subscribe' : 'transport';
    const detail = reason === 'rate' && [3, 136, 137].includes(code) ? 'unavailable'
      : reason === 'rate' && typeof code === 'string' ? 'restricted' : reason;
    this.noteCloud(stage, detail, code);
    this.emit('diagnostic', `mqtt.failed.${reason}`, this.diagnosticSnapshot());
    this.connectedAt = null;
    this.readyAt = null;
    this.pendingPush = null;
    this.finishTests(this.resultFor(reason));
    this.closeClient(client);
    this.onFailure(reason, delay);
    this.emit('change');
  }

  onFailure() {
    // LAN failures keep their retry schedule.
  }

  retryDelay(reason) {
    const backoff = this.failures <= 5 ? 10000 : this.failures <= 15 ? 60000 : 120000;
    return reason === 'unreachable' || reason === 'timeout' ? this.schedule.offlineProbe : backoff;
  }

  closeClient(client = this.client) {
    if (!client || this.closing) return this.closing;
    this.client = null;
    const hadTransport = Boolean(client.stream && !client.stream.closed);
    // Wait for the transport to close before opening a replacement socket.
    this.closing = new Promise((resolve) => {
      client.end(true, {}, () => {
        if (hadTransport && !client.stream?.closed) client.stream.once('close', resolve);
        else resolve();
      });
    }).finally(() => {
      this.closing = null;
    });
    return this.closing;
  }

  pulse() {
    if (!this.running || this.hasExpired()) return;
    try {
      const now = this.clock.now();
      if (this.offlineAt !== null && now - this.offlineAt >= this.schedule.offlineGrace
        && this.lastPrint !== null && this.readyAt === null) {
        this.resetData();
        this.emit('change');
      }

      if (!this.client && this.retryAt !== null && now >= this.retryAt) this.open();
      if (this.client && this.connectedAt === null && now - this.startAt >= this.schedule.connect) {
        this.fail('timeout');
      }
      if (this.client && this.connectedAt !== null && this.readyAt === null
        && now - this.connectedAt >= this.schedule.subscribe) this.fail('subscription');

      if (this.readyAt !== null && this.lastPacket !== null
        && now - this.lastPacket >= this.schedule.packetTimeout) this.fail('timeout');
      if (this.readyAt !== null) {
        this.offlineAt = null;
        this.checkTelemetry(now);
      }
      if (this.waiters.size && now >= this.testUntil) this.finishTests(this.readyAt === null ? 'timeout' : 'noData');
    } finally {
      if (this.running && !this.terminal) {
        this.timer = this.clock.setTimeout(() => this.pulse(), this.schedule.tick);
      }
    }
  }

  checkTelemetry(now) {
    if (this.pendingPush && now - this.pendingPush.sentAt >= this.schedule.pushResponseTimeout) {
      this.onPushFailure('timeout', now);
    }
    const stale = this.state.freshness(now, { readyAt: this.readyAt, staleMs: this.schedule.stale }) === 'stale';
    if (stale && !this.staleReported) {
      this.staleReported = true;
      this.staleSince = now;
      this.emit('diagnostic', 'telemetry.stale', this.diagnosticSnapshot());
      this.emit('change');
    }
    if (stale && this.stalePushFailures >= this.schedule.maxPushFailures) {
      this.fail('stale');
      return;
    }
    this.maybeRequestStatus(now, stale);
  }

  hasExpired() {
    return false;
  }

  maybeRequestStatus(now, stale) {
    if (this.pendingPush) return;
    const delay = this.lastPrint === null || stale ? this.schedule.firstDataRetry : this.schedule.periodicPush;
    const due = this.lastPush === null ? this.readyAt + this.schedule.initialPush : this.lastPush + delay;
    if ((this.testRequested && this.lastPush === null) || now >= due) {
      const trigger = this.lastPush === null ? 'initial' : stale ? 'stale' : this.lastPrint === null ? 'retry' : 'periodic';
      this.requestPushall(trigger);
    }
  }

  view() {
    const now = this.clock.now();
    const grace = this.offlineAt !== null && now - this.offlineAt < this.schedule.offlineGrace && this.lastPrint !== null;
    if (this.readyAt !== null || grace) {
      const freshness = this.state.freshness(now, { readyAt: this.readyAt ?? this.lastPrint, staleMs: this.schedule.stale });
      return { ...this.state.snapshot(), link: 'online', freshness };
    }
    return { link: this.offlineAt === null ? 'connecting' : 'offline' };
  }

  reconnect() {
    if (!this.running) return;
    this.emit('diagnostic', 'mqtt.manualReconnect', this.diagnosticSnapshot());
    this.finishTests('changed');
    this.autoReconnectPending = false;
    this.offlineAt = null;
    this.readyAt = null;
    this.connectedAt = null;
    this.retryAt = this.clock.now();
    this.resetData();
    this.closeClient();
    this.open();
  }

  test() {
    if (this.waiters.size === 0) {
      // Join an in-flight attempt. A sleeping session can retry immediately.
      if (!this.client && this.retryAt !== null) this.reconnect();
      this.testRequested = true;
      this.testUntil = this.clock.now() + this.schedule.test;
      this.onTestStart();
    }
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  onTestStart() {
    this.requestPushall('test');
  }

  finishTests(result) {
    for (const resolve of this.waiters) resolve(result);
    this.waiters.clear();
    this.testRequested = false;
  }

  stop() {
    this.running = false;
    this.clock.clearTimeout(this.timer);
    this.finishTests('changed');
    return this.closeClient();
  }
}


export class LanPrinterSession extends PrinterSession {
  mqttOptions() {
    return {
      host: this.printer.ip, username: 'bblp', password: this.printer.accessCode,
      rejectUnauthorized: false
    };
  }
}

const certificateErrors = new Set(['ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']);

export class CloudPrinterSession extends PrinterSession {
  constructor(printer, { guard = {}, schedule = cloudTiming, ...options } = {}) {
    super(printer, { ...options, schedule });
    this.guard = guard;
    this.terminal = null;
  }

  get mode() {
    return 'cloud';
  }

  get subscriptionState() {
    return this.readyAt !== null ? 'granted' : 'pending';
  }

  mqttOptions() {
    return {
      host: brokerFor(this.printer.region), username: this.printer.username, password: this.printer.token,
      rejectUnauthorized: true, minVersion: 'TLSv1.2'
    };
  }

  mayConnect() {
    if (this.terminal || this.hasExpired()) return false;
    if (!brokerFor(this.printer.region)) {
      this.suspend('cloudRegionInvalid');
      return false;
    }
    const now = this.clock.now();
    if (now < (this.guard.nextConnect ?? 0)) {
      this.retryAt = this.guard.nextConnect;
      this.offlineAt ??= now;
      return false;
    }
    this.guard.nextConnect = now + 30000;
    this.noteCloud('connect', 'started');
    return true;
  }

  noteCloud(stage, result, code) {
    this.emit('diagnostic', 'cloud.mqtt', {
      stage, result, region: this.printer.region, host: brokerFor(this.printer.region), port: cloudMqttPort,
      reasonCode: typeof code === 'number' ? code : undefined,
      net: typeof code === 'string' ? code : undefined,
      mqttSocksProxy: requestEnvironment().mqttSocksProxy
    });
  }

  classify(error) {
    if (certificateErrors.has(error?.code)) return 'tls';
    if ([3, 136, 137, 151, 159].includes(error?.code) || /ALERT_ACCESS_DENIED$/.test(error?.code ?? '')) {
      return 'rate';
    }
    return super.classify(error);
  }

  retryDelay(reason) {
    if (reason === 'auth' || reason === 'subscription' || reason === 'tls') return null;
    if (this.connectedAt !== null && reason !== 'stale' && this.clock.now() - this.connectedAt >= this.schedule.stable) {
      this.guard.rateAttempts = 0;
    }
    if (reason === 'rate') {
      this.guard.rateAttempts = (this.guard.rateAttempts ?? 0) + 1;
      this.guard.nextConnect = this.clock.now() + (this.guard.rateAttempts === 1 ? 120000 : 300000);
      return this.guard.rateAttempts >= 3 ? null : this.guard.nextConnect - this.clock.now();
    }
    return cloudBackoffMs[Math.min(Math.max(this.failures - 1, 0), cloudBackoffMs.length - 1)];
  }

  onFailure(reason, delay) {
    if (delay !== null) {
      this.guard.nextConnect = this.retryAt;
      return;
    }
    this.suspend(this.resultFor(reason));
  }

  resultFor(reason) {
    if (reason === 'rate') {
      if ([3, 136, 137].includes(this.failureCode)) return 'cloudMqttServer';
      return typeof this.failureCode === 'string' ? 'cloudMqttBlocked' : 'cloudRate';
    }
    return { auth: 'cloudMqttAuth', subscription: 'cloudMqttBlocked', tls: 'cloudTls' }[reason] ?? reason;
  }

  suspend(result) {
    this.terminal = result;
    this.retryAt = null;
    this.readyAt = null;
    this.autoReconnectPending = false;
    this.clock.clearTimeout(this.timer);
    this.finishTests(result);
    this.closeClient();
    if (result === 'cloudReauth' || result === 'cloudMqttAuth') this.emit('authorization', result);
    this.emit('change');
  }

  hasExpired() {
    if (!this.printer.expires || this.clock.wall() < this.printer.expires) return false;
    if (!this.terminal) {
      this.noteCloud('credential', 'expired');
      this.emit('diagnostic', 'mqtt.failed.auth', this.diagnosticSnapshot());
      this.suspend('cloudReauth');
    }
    return true;
  }

  maybeRequestStatus(now, stale) {
    if (this.pendingPush || !this.client?.connected) return;
    if (now < (this.guard.nextPushAt ?? 0)) return;
    let trigger = null;
    if (this.lastPrint === null) {
      const due = this.lastPush === null ? this.readyAt + this.schedule.initialPush : this.lastPush + this.schedule.firstDataRetry;
      if (now >= due) trigger = this.lastPush === null ? 'initial' : stale ? 'stale' : 'retry';
    } else if (stale) {
      const due = this.lastPush === null ? now : this.lastPush + this.schedule.firstDataRetry;
      if (now >= due) trigger = 'stale';
    } else {
      // Proactive keep-fresh only when quiet (e.g. idle printer). Active printing resets lastPrint continuously.
      const quietSince = this.lastPrint;
      const pushDue = this.lastPush === null ? quietSince + this.schedule.periodicPush : this.lastPush + this.schedule.periodicPush;
      if (now - quietSince >= this.schedule.periodicPush && now >= pushDue) trigger = 'periodic';
    }
    if (!trigger) return;
    if (this.requestPushall(trigger)) {
      this.guard.nextPushAt = now + this.schedule.minPushGap;
    }
  }

  reconnect() {
    const now = this.clock.now();
    if (now < (this.guard.nextConnect ?? 0) || this.hasExpired()) return;
    if (['cloudReauth', 'cloudMqttAuth', 'cloudTls', 'cloudRegionInvalid'].includes(this.terminal)
      || (this.terminal === 'cloudMqttBlocked' && this.failure === 'subscription')) return;
    this.guard.rateAttempts = 0;
    const wasTerminal = Boolean(this.terminal);
    this.terminal = null;
    super.reconnect();
    if (wasTerminal && this.running) this.pulse();
  }

  test() {
    if (this.terminal) return Promise.resolve(this.terminal);
    if (!this.client && this.clock.now() < (this.guard.nextConnect ?? 0)) {
      return Promise.resolve(this.failure === 'rate' ? this.resultFor('rate') : 'cloudCooldown');
    }
    if (this.readyAt !== null && this.view().freshness === 'live') return Promise.resolve('ok');
    return super.test();
  }

  onTestStart() {
    // Testing never sends an additional cloud request.
  }

  view() {
    const links = {
      cloudReauth: 'reauth', cloudMqttAuth: 'reauth', cloudRate: 'rateLimited',
      cloudMqttServer: 'offline', cloudMqttBlocked: 'blocked', cloudTls: 'blocked', cloudRegionInvalid: 'blocked'
    };
    if (this.terminal) return { link: links[this.terminal] };
    if (!this.client && this.failure === 'rate') return { link: links[this.resultFor('rate')] };
    return { ...super.view(), cloud: true };
  }
}

class CloudReport extends PrinterSession {
  constructor(printer, hub) {
    super(printer, { clock: hub.clock, schedule: hub.schedule });
    this.hub = hub;
    this.running = true;
    this.subscription = 'pending';
    this.reasonCode = null;
    this.deviceOffline = false;
    this.probeFailures = 0;
    this.nextProbeAt = null;
  }

  get mode() {
    return 'cloud';
  }

  get subscriptionState() {
    return this.subscription;
  }

  mqttState() {
    return this.hub.mqttState();
  }

  resetData() {
    super.resetData();
    this.deviceOffline = false;
    this.probeFailures = 0;
    this.nextProbeAt = null;
  }

  diagnosticSnapshot(extra = {}) {
    return super.diagnosticSnapshot({
      lastHeartbeatAt: iso(this.hub.lastHeartbeatWall),
      reconnectCount: this.hub.reconnectCount,
      ...extra
    });
  }

  receive(bytes) {
    const wasDeviceOffline = this.deviceOffline;
    const wasStale = this.staleReported;
    const ok = super.receive(bytes);
    if (!ok) return false;
    this.hub.failures = 0;
    if (this.hub.guard) this.hub.guard.rateAttempts = 0;
    if (wasDeviceOffline) {
      this.deviceOffline = false;
      this.probeFailures = 0;
      this.nextProbeAt = null;
      if (!wasStale) this.emit('diagnostic', 'telemetry.recovered', this.diagnosticSnapshot());
      this.emit('change');
    }
    return true;
  }

  view() {
    if (this.subscription === 'denied') return { link: 'blocked', subscription: this.subscription };
    if (this.subscription === 'deferred') return { link: 'standby', subscription: this.subscription };
    if (!this.hub.client || this.hub.readyAt === null || this.readyAt === null) {
      const { link } = this.hub.view();
      return { link: link === 'online' ? 'connecting' : link, subscription: this.subscription };
    }
    if (this.deviceOffline) return { link: 'offline', cloud: true, subscription: this.subscription };
    return { ...super.view(), cloud: true, subscription: this.subscription };
  }

  test() {
    const view = this.view();
    if (this.subscription === 'denied' || this.subscription === 'deferred') return Promise.resolve('cloudMqttBlocked');
    if (view.freshness === 'live') return Promise.resolve('ok');
    if (this.hub.terminal) return Promise.resolve(this.hub.terminal);
    if (!this.hub.client && this.clock.now() < (this.hub.guard.nextConnect ?? 0)) return this.hub.test();
    if (!this.waiters.size) {
      this.testRequested = true;
      this.testUntil = this.clock.now() + this.schedule.test;
    }
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  reconnect() {
    this.hub.reconnect();
  }
}

export class CloudAccountSession extends CloudPrinterSession {
  constructor(printer, options) {
    super(printer, options);
    this.reports = new Map();
    this.topics = new Map();
  }

  update(printers, activeSerial) {
    const previous = this.activeSerial;
    this.activeSerial = printers.some(({ serial }) => serial === activeSerial)
      ? activeSerial : printers[0]?.serial;
    const selected = this.reports.get(this.activeSerial);
    if (previous !== this.activeSerial && this.guard.single && selected?.subscription === 'denied') {
      this.resetReport(selected, 'pending');
    }
    const configured = new Set(printers.map(({ serial }) => serial));
    for (const [serial, report] of this.reports) {
      if (configured.has(serial)) continue;
      report.running = false;
      report.finishTests('changed');
      this.reports.delete(serial);
      this.topics.delete(report.reportTopic);
    }
    for (const printer of printers) {
      if (this.reports.has(printer.serial)) continue;
      const report = new CloudReport(printer, this);
      this.reports.set(printer.serial, report);
      this.topics.set(report.reportTopic, report);
      report.on('finished', () => this.emit('finished', printer.serial));
      report.on('diagnostic', (event, detail) => this.emit('diagnostic', event, detail));
      report.on('change', () => this.emit('change', printer.serial));
    }
    if (this.client?.connected && this.connectedAt !== null) this.reconcile(this.client);
  }

  subscribeClient(client) {
    this.wire = new Set();
    this.pending = null;
    this.reconcile(client);
  }

  reconcile(client) {
    if (this.client !== client || this.pending || !this.wire) return;
    const desired = [...this.reports.values()].filter((report) => !this.guard.single || report.printer.serial === this.activeSerial);
    const needed = new Set(desired.map(({ reportTopic }) => reportTopic));
    for (const report of this.reports.values()) {
      if (needed.has(report.reportTopic)) {
        if (report.subscription === 'deferred') report.subscription = 'pending';
      } else if (report.subscription !== 'deferred' && report.subscription !== 'denied') {
        this.resetReport(report, 'deferred');
      }
    }
    const removals = [...this.wire].filter((topic) => !needed.has(topic));
    if (removals.length) {
      const operation = { at: this.clock.now(), extra: false };
      this.pending = operation;
      client.unsubscribe(removals, (error) => {
        if (this.client !== client || this.pending !== operation) return;
        this.pending = null;
        if (error) return this.fail('subscription', client);
        for (const topic of removals) this.wire.delete(topic);
        this.reconcile(client);
      });
      return;
    }
    const target = desired.find((report) => report.printer.serial === this.activeSerial && report.subscription === 'pending')
      ?? desired.find((report) => report.subscription === 'pending');
    if (!target) {
      // An accepted transport stays available for manual device selection even if every topic was denied.
      this.readyAt ??= this.clock.now();
      return;
    }
    const topic = target.reportTopic;
    if (this.wire.has(topic)) {
      target.subscription = 'granted';
      target.readyAt = this.clock.now();
      this.emit('change', target.printer.serial);
      this.reconcile(client);
      return;
    }
    const operation = { at: this.clock.now(), extra: this.wire.size > 0, topic, queued: [], bytes: 0 };
    this.pending = operation;
    client.subscribe(topic, { qos: 0 }, (error, grants, packet) => {
      if (this.client !== client || this.pending !== operation) return;
      this.pending = null;
      const grant = packet?.granted?.[0] ?? (typeof error?.code === 'number' ? error.code : grants?.find((entry) => entry.topic === topic)?.qos);
      const accepted = !error && grant === 0;
      if (accepted) this.wire.add(topic);
      if (this.topics.get(topic) === target && (!this.guard.single || this.activeSerial === target.printer.serial)) {
        target.subscription = accepted ? 'granted' : 'denied';
        target.reasonCode = Number.isInteger(grant) ? grant : null;
        if (accepted) {
          target.readyAt = this.clock.now();
          this.readyAt ??= target.readyAt;
          this.noteCloud('subscribe', 'accepted', grant);
          for (const bytes of operation.queued) this.receiveTopic(topic, bytes);
        } else {
          target.finishTests('cloudMqttBlocked');
          if (operation.extra) this.enableFallback();
        }
        this.emit('diagnostic', accepted ? 'cloud.topic.granted' : 'cloud.topic.denied', target.diagnosticSnapshot());
        this.emit('change', target.printer.serial);
      }
      this.reconcile(client);
    });
  }

  enableFallback() {
    if (this.guard.single) return;
    this.guard.single = true;
    this.emit('diagnostic', 'cloud.topic.singleFallback');
  }

  receiveTopic(topic, bytes) {
    const report = this.topics.get(topic);
    if (report?.subscription !== 'granted') {
      const pending = this.pending;
      if (report && pending?.topic === topic && pending.queued.length < 8 && pending.bytes + bytes.length <= 512 * 1024) {
        pending.queued.push(bytes);
        pending.bytes += bytes.length;
      }
      return;
    }
    const first = report.lastPrint === null;
    if (report.receive(bytes) && first) {
      this.emit('diagnostic', 'cloud.topic.firstReport', report.diagnosticSnapshot());
    }
  }

  resetReport(report, subscription) {
    report.readyAt = null;
    report.reasonCode = null;
    report.finishTests('changed');
    report.resetData();
    report.subscription = subscription;
  }

  closeClient(client = this.client) {
    if (client) {
      this.pending = null;
      this.wire = null;
      for (const report of this.reports.values()) this.resetReport(report, 'pending');
    }
    return super.closeClient(client);
  }

  fail(reason, client, code) {
    if (this.pending?.extra) this.enableFallback();
    super.fail(reason, client, code);
  }

  pulse() {
    if (!this.running) return;
    const now = this.clock.now();
    if (this.pending && now - this.pending.at >= this.schedule.subscribe) {
      if (this.pending.extra) {
        this.enableFallback();
        this.pending = null;
        this.fail('transport'); // Fall back after the normal cloud backoff.
      } else this.fail('subscription');
    }
    for (const report of this.reports.values()) {
      if (report.waiters.size && now >= report.testUntil) report.finishTests(report.readyAt === null ? 'timeout' : 'noData');
    }
    super.pulse();
  }

  checkTelemetry(now) {
    const granted = [...this.reports.values()].filter((report) => report.subscription === 'granted' && report.readyAt !== null);
    if (!granted.length) return;

    for (const report of granted) {
      if (report.pendingPush && now - report.pendingPush.sentAt >= this.schedule.pushResponseTimeout) {
        const wasOffline = report.deviceOffline;
        report.onPushFailure('timeout', now);
        if (wasOffline) {
          report.probeFailures += 1;
          const delay = cloudBackoffMs[Math.min(report.probeFailures - 1, cloudBackoffMs.length - 1)];
          report.nextProbeAt = now + delay;
        }
      }
      const stale = report.state.freshness(now, { readyAt: report.readyAt, staleMs: this.schedule.stale }) === 'stale';
      if (stale && !report.staleReported) {
        report.staleReported = true;
        report.staleSince = now;
        report.emit('diagnostic', 'telemetry.stale', report.diagnosticSnapshot());
        report.emit('change');
      }
    }

    const anyLive = granted.some((report) => !report.deviceOffline && report.lastPrint !== null
      && report.state.freshness(now, { readyAt: report.readyAt, staleMs: this.schedule.stale }) === 'live');

    for (const report of granted) {
      if (report.deviceOffline) continue;
      const stale = report.state.freshness(now, { readyAt: report.readyAt, staleMs: this.schedule.stale }) === 'stale';
      if (!stale || report.stalePushFailures < this.schedule.maxPushFailures) continue;
      if (!anyLive) {
        // Every subscribed printer on this account is unresponsive despite broker heartbeat: recover the socket.
        this.fail('stale');
        return;
      }
      // Keep the healthy socket up for other live printers, mark this device offline, and probe on cloud backoff.
      report.deviceOffline = true;
      report.stalePushFailures = 0;
      report.probeFailures += 1;
      const delay = cloudBackoffMs[Math.min(report.probeFailures - 1, cloudBackoffMs.length - 1)];
      report.nextProbeAt = now + delay;
      report.emit('diagnostic', 'telemetry.offline', report.diagnosticSnapshot());
      report.emit('change');
    }

    this.maybeRequestStatus(now);
  }

  requestReportPushall(report, trigger, now) {
    if (!this.client?.connected) return false;
    const seq = String(++this.sequence);
    const wall = this.clock.wall();
    report.lastPush = now;
    report.lastPushWall = wall;
    report.lastPushTrigger = trigger;
    report.lastPushResult = 'pending';
    report.pendingPush = { seq, trigger, sentAt: now, sentWall: wall };
    report.emit('diagnostic', 'pushall.request', report.diagnosticSnapshot({ trigger, seq: Number(seq) }));
    const payload = JSON.stringify({
      pushing: { sequence_id: seq, command: 'pushall', version: 1, push_target: 1 }
    });
    try {
      this.client.publish(report.requestTopic, payload, { qos: 0, retain: false }, (error) => {
        if (error && report.pendingPush?.seq === seq) {
          const wasOffline = report.deviceOffline;
          report.onPushFailure('publishError', this.clock.now());
          if (wasOffline) {
            report.probeFailures += 1;
            const delay = cloudBackoffMs[Math.min(report.probeFailures - 1, cloudBackoffMs.length - 1)];
            report.nextProbeAt = this.clock.now() + delay;
          }
        }
      });
      this.guard.nextPushAt = now + this.schedule.minPushGap;
      return true;
    } catch {
      report.onPushFailure('publishError', now);
      return false;
    }
  }

  maybeRequestStatus(now) {
    if (now < (this.guard.nextPushAt ?? 0) || !this.client?.connected) return;
    const candidates = [];
    for (const report of this.reports.values()) {
      if (report.subscription !== 'granted' || report.readyAt === null || report.pendingPush) continue;
      let priority = null;
      let trigger = null;
      let due = Infinity;
      const stale = report.state.freshness(now, { readyAt: report.readyAt, staleMs: this.schedule.stale }) === 'stale';
      if (report.deviceOffline) {
        if (report.nextProbeAt !== null && now >= report.nextProbeAt) {
          priority = 3;
          trigger = 'probe';
          due = report.nextProbeAt;
        }
      } else if (report.lastPrint === null) {
        due = report.lastPush === null ? report.readyAt + this.schedule.initialPush : report.lastPush + this.schedule.firstDataRetry;
        if (now >= due) {
          priority = 1;
          trigger = report.lastPush === null ? 'initial' : stale ? 'stale' : 'retry';
        }
      } else if (stale) {
        due = report.lastPush === null ? now : report.lastPush + this.schedule.firstDataRetry;
        if (now >= due) {
          priority = 2;
          trigger = 'stale';
        }
      } else {
        const pushDue = report.lastPush === null
          ? report.lastPrint + this.schedule.periodicPush
          : report.lastPush + this.schedule.periodicPush;
        if (now - report.lastPrint >= this.schedule.periodicPush && now >= pushDue) {
          priority = 4;
          trigger = 'periodic';
          due = Math.max(report.lastPrint + this.schedule.periodicPush, pushDue);
        }
      }
      if (priority !== null) candidates.push({ report, priority, trigger, due });
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => a.priority - b.priority
      || (a.report.printer.serial === this.activeSerial ? -1 : b.report.printer.serial === this.activeSerial ? 1 : 0)
      || a.due - b.due);
    const chosen = candidates[0];
    this.requestReportPushall(chosen.report, chosen.trigger, now);
  }
}
