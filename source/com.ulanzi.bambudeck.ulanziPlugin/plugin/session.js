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
  offlineProbe: 20000, test: 11000, stable: 30000, tick: 500
});

export const cloudTiming = Object.freeze({
  ...timing, keepalive: 30, connect: 10000, subscribe: 10000, packetTimeout: 50000,
  stale: 120000, test: 18000
});

const time = { now: () => performance.now(), wall: Date.now, setTimeout, clearTimeout };
const networkErrors = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENETDOWN', 'ENOTFOUND', 'EPIPE', 'ENETRESET'
]);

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
    this.running = false;
    this.readyAt = null;
    this.offlineAt = null;
    this.waiters = new Set();
    this.resetData();
  }

  resetData() {
    this.state = new PrinterState(this.printer.serial);
    this.lastPacket = null;
    this.lastPrint = null;
    this.lastPush = null;
    this.staleReported = false;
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
    this.retryAt = null;
    this.startAt = this.clock.now();
    this.connectedAt = null;
    this.readyAt = null;
    this.failure = null;
    this.failureCode = null;
    this.emit('diagnostic', 'mqtt.connecting');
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
      client.on('packetreceive', () => {
        if (this.client === client) this.lastPacket = this.clock.now();
      });
      client.on('connect', () => {
        if (this.client !== client) return;
        this.connectedAt = this.clock.now();
        this.noteCloud('connect', 'accepted', 0);
        client.subscribe(this.reportTopic, { qos: 0 }, (error, grants) => {
          if (this.client !== client) return;
          if (error || grants?.[0]?.qos !== 0) return this.fail('subscription', client, grants?.[0]?.qos ?? error?.code);
          this.readyAt = this.clock.now();
          this.noteCloud('subscribe', 'accepted', 0);
          this.emit('diagnostic', 'mqtt.subscribed');
        });
      });
      client.on('message', (topic, bytes, packet) => {
        if (this.client !== client || topic !== this.reportTopic || packet?.retain) return;
        this.receive(bytes);
      });
    } catch (error) {
      this.fail(this.classify(error), this.client, error?.code);
    }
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
      return;
    }
    if (!this.state.merge(frame, this.clock.wall())) return;
    if (this.lastPrint === null || this.staleReported) this.emit('diagnostic', 'telemetry.live');
    this.lastPrint = this.clock.now();
    this.staleReported = false;
    const phase = this.state.values.phase;
    const completed = phase === 'finished' && this.lastPhase && this.lastPhase !== 'finished'
      && this.lastPhase !== 'unknown';
    if (phase) this.lastPhase = phase;
    if (completed) {
      this.emit('diagnostic', 'telemetry.finished');
      this.emit('finished');
    }
    if (this.testRequested) this.finishTests('ok');
  }

  requestPushall() {
    if (this.readyAt === null || !this.client?.connected) return;
    this.lastPush = this.clock.now();
    this.client.publish(this.requestTopic, JSON.stringify({
      pushing: { sequence_id: String(++this.sequence), command: 'pushall', version: 1, push_target: 1 }
    }), { qos: 0, retain: false });
  }

  fail(reason, client = this.client, code) {
    const now = this.clock.now();
    if (this.connectedAt !== null && now - this.connectedAt >= this.schedule.stable) this.failures = 0;
    this.failures += 1;
    const delay = this.retryDelay(reason);
    this.retryAt = delay === null ? null : now + delay;
    this.offlineAt ??= now;
    this.failure = reason;
    this.failureCode = code;
    const stage = this.connectedAt === null ? 'connect' : this.readyAt === null ? 'subscribe' : 'transport';
    const detail = reason === 'rate' && [3, 136, 137].includes(code) ? 'unavailable'
      : reason === 'rate' && typeof code === 'string' ? 'restricted' : reason;
    this.noteCloud(stage, detail, code);
    this.emit('diagnostic', `mqtt.failed.${reason}`);
    this.connectedAt = null;
    this.readyAt = null;
    this.finishTests(this.resultFor(reason));
    this.closeClient(client);
    this.onFailure(reason, delay);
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
    const now = this.clock.now();
    if (this.offlineAt !== null && now - this.offlineAt >= this.schedule.offlineGrace
      && this.lastPrint !== null && this.readyAt === null) this.resetData();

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
      const stale = now - (this.lastPrint ?? this.readyAt) >= this.schedule.stale;
      if (stale && !this.staleReported) {
        this.staleReported = true;
        this.emit('diagnostic', 'telemetry.stale');
      }
      this.maybeRequestStatus(now, stale);
    }
    if (this.waiters.size && now >= this.testUntil) this.finishTests(this.readyAt === null ? 'timeout' : 'noData');
    if (this.running && !this.terminal) this.timer = this.clock.setTimeout(() => this.pulse(), this.schedule.tick);
  }

  hasExpired() {
    return false;
  }

  maybeRequestStatus(now, stale) {
    const delay = this.lastPrint === null || stale ? this.schedule.firstDataRetry : this.schedule.periodicPush;
    const due = this.lastPush === null ? this.readyAt + this.schedule.initialPush : this.lastPush + delay;
    if ((this.testRequested && this.lastPush === null) || now >= due) this.requestPushall();
  }

  view() {
    const now = this.clock.now();
    const grace = this.offlineAt !== null && now - this.offlineAt < this.schedule.offlineGrace && this.lastPrint !== null;
    if (this.readyAt !== null || grace) {
      const freshness = now - (this.lastPrint ?? this.readyAt) >= this.schedule.stale ? 'stale'
        : this.lastPrint === null ? 'waiting' : 'live';
      return { ...this.state.snapshot(), link: 'online', freshness };
    }
    return { link: this.offlineAt === null ? 'connecting' : 'offline' };
  }

  reconnect() {
    if (!this.running) return;
    this.emit('diagnostic', 'mqtt.manualReconnect');
    this.finishTests('changed');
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
    this.requestPushall();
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
    if (this.connectedAt !== null && this.clock.now() - this.connectedAt >= this.schedule.stable) {
      this.guard.rateAttempts = 0;
    }
    if (reason === 'rate') {
      this.guard.rateAttempts = (this.guard.rateAttempts ?? 0) + 1;
      this.guard.nextConnect = this.clock.now() + (this.guard.rateAttempts === 1 ? 120000 : 300000);
      return this.guard.rateAttempts >= 3 ? null : this.guard.nextConnect - this.clock.now();
    }
    return [30000, 60000, 120000, 300000][Math.min(Math.max(this.failures - 1, 0), 3)];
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
    this.clock.clearTimeout(this.timer);
    this.finishTests(result);
    this.closeClient();
    if (result === 'cloudReauth' || result === 'cloudMqttAuth') this.emit('authorization', result);
  }

  hasExpired() {
    if (!this.printer.expires || this.clock.wall() < this.printer.expires) return false;
    if (!this.terminal) {
      this.noteCloud('credential', 'expired');
      this.emit('diagnostic', 'mqtt.failed.auth');
      this.suspend('cloudReauth');
    }
    return true;
  }

  maybeRequestStatus(now) {
    if (now < (this.guard.nextSnapshot ?? 0) || this.lastPush !== null
      || now < this.readyAt + this.schedule.initialPush) return;
    // One snapshot can seed the cache. Sustained monitoring uses subscription.
    this.requestPushall();
    this.guard.nextSnapshot = now + 300000;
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
