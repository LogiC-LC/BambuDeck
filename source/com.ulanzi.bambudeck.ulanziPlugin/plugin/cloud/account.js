import { randomUUID } from 'node:crypto';
import { CloudApi, CloudError, isRegion, isToken } from './api.js';
import { credentialVault } from './vault.js';

const challengeTtl = 10 * 60_000;
const refreshInterval = 60_000;
const commands = new Set(['cloud.email', 'cloud.password', 'cloud.code', 'cloud.token', 'cloud.list',
  'cloud.select', 'cloud.logout', 'cloud.cancel']);
const safeErrors = new Set(['cloudNetwork', 'cloudResponse', 'cloudRate', 'cloudCooldown', 'cloudBlocked',
  'cloudCsrf', 'cloudReauth', 'cloudDenied', 'cloudTokenInvalid', 'cloudVault', 'cloudBusy',
  'cloudChallengeExpired', 'cloudInput', 'cloudPrinterMissing', 'cloudSignedOut', 'saveFailed',
  'cloudUnauthorized', 'cloudChallenge', 'cloudProxyAuth', 'cloudServer', 'cloudRedirect',
  'cloudHttpTls', 'cloudRegionInvalid', 'cloudRegionMismatch', 'cloudMqttAuth', 'cnTokenRequired']);

function email(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) || trimmed.length > 254) throw new CloudError('cloudInput');
  return trimmed;
}

export class CloudAccount {
  constructor(store, { api, vault = credentialVault(), now = Date.now,
    change = () => {}, diagnostic = () => {} } = {}) {
    this.store = store;
    this.api = api ?? new CloudApi({ diagnostic });
    this.vault = vault;
    this.now = now;
    this.change = change;
    this.diagnostic = diagnostic;
    this.record = null;
    this.printers = [];
    this.lastList = null;
    this.status = 'cloudSignedOut';
    this.authUntil = new Map();
    this.mailUntil = new Map();
  }

  get settings() {
    return this.store.settings.cloud ?? { key: null, region: 'international', printer: null };
  }

  initialize() {
    if (this.initializing) return this.initializing;
    if (!this.settings.key) {
      this.initializing = Promise.resolve();
      return this.initializing;
    }
    this.status = 'cloudLoading';
    this.initializing = (async () => {
      try {
        const record = await this.vault.read();
        if (record?.id === this.settings.key && record.region === this.settings.region) {
          this.record = record;
          this.status = 'cloudSignedIn';
          if (this.settings.printer) this.printers = [this.settings.printer];
        } else this.status = 'cloudReauth';
      } catch {
        this.status = 'cloudVault';
        this.diagnostic('cloud.result.cloudVault');
      }
      if (!this.closed) this.change();
    })();
    return this.initializing;
  }

  currentStatus() {
    return this.record?.expires && this.now() >= this.record.expires ? 'cloudReauth' : this.status;
  }

  view(owner) {
    const pending = this.challenge?.owner === owner && this.challenge.until > this.now() ? this.challenge : null;
    return {
      region: pending?.region || this.record?.region || this.settings.region,
      status: this.currentStatus(), challenge: pending?.kind ?? null, hasAuthorization: Boolean(this.settings.key),
      printers: this.printers, selected: this.record ? this.settings.printer?.serial ?? '' : ''
    };
  }

  printer() {
    const stored = this.settings;
    if (!stored.printer || !this.record || this.currentStatus() !== 'cloudSignedIn') return null;
    const { region, token, username, expires } = this.record;
    return { ...stored.printer, id: 'cloud', mode: 'cloud', region, token, username, expires };
  }

  invalidate(result = 'cloudReauth') {
    if (this.status !== 'cloudSignedIn') return;
    this.status = result;
    this.diagnostic(`cloud.result.${result}`);
    this.change();
  }

  async command(owner, type, payload, secret) {
    if (!commands.has(type) || this.closed) return { result: 'cloudInput' };
    if (this.operation) return { result: 'cloudBusy' };
    const controller = new AbortController();
    this.aborter = controller;
    this.operation = this.perform(owner, type, payload, secret, controller.signal);
    try {
      const result = await this.operation;
      this.diagnostic(`cloud.result.${result}`);
      return { result };
    } catch (error) {
      const result = error instanceof CloudError && safeErrors.has(error.code) ? error.code : 'cloudResponse';
      this.diagnostic(`cloud.result.${result}`);
      return {
        result, retryMs: error instanceof CloudError ? error.retryMs : 0,
        detail: error instanceof CloudError ? error.detail : undefined
      };
    } finally {
      this.operation = null;
      this.aborter = null;
    }
  }

  async perform(owner, type, payload, secret, signal) {
    await this.initialize();
    if (this.closed) throw new CloudError('cloudNetwork');
    const { region } = payload;
    if (type === 'cloud.cancel') {
      if (this.challenge?.owner === owner) this.challenge = null;
      return 'cloudCancelled';
    }
    if (type === 'cloud.logout') return this.logout();
    if (type === 'cloud.list' || type === 'cloud.select') {
      if (region !== undefined && (!isRegion(region) || (this.record && region !== this.record.region))) {
        throw new CloudError('cloudRegionMismatch');
      }
      return type === 'cloud.list' ? this.refresh(signal) : this.select(payload);
    }
    if (!isRegion(region)) throw new CloudError('cloudRegionInvalid');
    if (!secret || typeof secret !== 'object') throw new CloudError('cloudInput');

    const delay = (this.authUntil.get(region) ?? 0) - this.now();
    if (delay > 0) throw new CloudError('cloudCooldown', delay);
    let result;
    try {
      result = await this.authenticate(owner, type, region, secret, signal);
    } catch (error) {
      if (['cloudDenied', 'cloudReauth', 'cloudUnauthorized'].includes(error?.code)) {
        this.authUntil.set(region, this.now() + 15000);
      }
      if (error?.code === 'cloudCsrf') this.challenge = null;
      throw error;
    }
    return result;
  }

  async authenticate(owner, type, region, secret, signal) {
    if (type === 'cloud.token') {
      this.challenge = null;
      return this.accept(region, typeof secret.token === 'string' ? secret.token.trim() : '', signal);
    }
    if (type === 'cloud.code') {
      const pending = this.challenge;
      if (!pending || pending.owner !== owner || pending.region !== region || pending.until <= this.now()) {
        throw new CloudError('cloudChallengeExpired');
      }
      if (typeof secret.code !== 'string' || !/^\d{6}$/.test(secret.code)) throw new CloudError('cloudInput');
      const answer = pending.kind === 'totp'
        ? await this.api.totp(region, pending.key, secret.code, signal)
        : await this.api.login(region, pending.email, { code: secret.code }, signal);
      if (answer.token) {
        this.challenge = null;
        return this.accept(region, answer.token, signal);
      }
      if (answer.challenge !== pending.kind) return this.remember(owner, region, pending.email, answer);
      throw new CloudError('cloudDenied');
    }

    if (region === 'cn' && /^(?:\+?86)?1\d{10}$/.test(String(secret.email ?? '').replace(/[ -]/g, ''))) {
      throw new CloudError('cnTokenRequired');
    }
    const account = email(secret.email);
    this.challenge = null;
    if (type === 'cloud.email') {
      const delay = (this.mailUntil.get(region) ?? 0) - this.now();
      if (delay > 0) throw new CloudError('cloudCooldown', delay);
      const answer = await this.api.sendEmail(region, account, signal);
      this.mailUntil.set(region, this.now() + 60000);
      return this.remember(owner, region, account, answer);
    }
    if (typeof secret.password !== 'string' || !secret.password || secret.password.length > 512) {
      throw new CloudError('cloudInput');
    }
    const answer = await this.api.login(region, account, { password: secret.password }, signal);
    return answer.token ? this.accept(region, answer.token, signal) : this.remember(owner, region, account, answer);
  }

  remember(owner, region, emailAddress, answer) {
    this.challenge = {
      owner, region, email: emailAddress, kind: answer.challenge, key: answer.key, until: this.now() + challengeTtl
    };
    return answer.challenge === 'totp' ? 'cloudTotpNeeded' : 'cloudEmailNeeded';
  }

  async accept(region, token, signal) {
    if (!isToken(token)) throw new CloudError('cloudTokenInvalid');
    const { printers, ...record } = await this.api.authorize(region, token, signal);
    const previous = this.record;
    const sameAccount = previous?.username === record.username && previous.region === region;
    const selected = sameAccount && printers.find(({ serial }) => serial === this.settings.printer?.serial);
    record.id = randomUUID();
    if (this.closed) throw new CloudError('cloudNetwork');
    await this.vault.save(record);
    try {
      this.persist({ region, key: record.id, printer: selected || null });
    } catch (error) {
      if (previous) await this.vault.save(previous);
      else await this.vault.clear();
      throw error;
    }
    this.record = record;
    this.printers = printers;
    this.lastList = this.now();
    this.status = 'cloudSignedIn';
    this.change();
    return printers.length ? 'cloudSignedIn' : 'cloudNoPrinters';
  }

  async refresh(signal) {
    if (this.currentStatus() === 'cloudReauth') throw new CloudError('cloudReauth');
    if (this.status !== 'cloudSignedIn' || !this.record) throw new CloudError(this.status);
    if (this.lastList === null || this.now() - this.lastList >= refreshInterval) {
      try {
        this.printers = await this.api.devices(this.record.region, this.record.token, signal);
        this.lastList = this.now();
      } catch (error) {
        if (error?.code === 'cloudReauth') this.invalidate();
        throw error;
      }
    }
    return this.printers.length ? 'cloudListReady' : 'cloudNoPrinters';
  }

  select(payload) {
    if (this.currentStatus() !== 'cloudSignedIn' || !this.record) throw new CloudError(this.currentStatus());
    const printer = this.printers.find(({ serial }) => serial === payload.serial);
    if (!printer) throw new CloudError('cloudPrinterMissing');
    if (!Number.isInteger(payload.refreshMs) || payload.refreshMs < 500 || payload.refreshMs > 5000) {
      return 'invalidRefresh';
    }
    this.persist({ region: this.record.region, key: this.record.id, printer }, {
      mode: 'cloud', refreshMs: payload.refreshMs
    });
    this.change();
    return 'cloudSelected';
  }

  async logout() {
    this.challenge = null;
    this.status = 'cloudSignedOut';
    this.record = null;
    this.printers = [];
    this.lastList = null;
    this.change();
    try {
      await this.vault.clear();
    } catch {
      this.status = 'cloudVault';
      throw new CloudError('cloudVault');
    }
    this.persist({ region: this.settings.region, key: null, printer: null });
    this.change();
    return 'cloudLoggedOut';
  }

  persist(cloud, display = {}) {
    try {
      this.store.save({ ...this.store.settings, ...display, cloud });
    } catch {
      throw new CloudError('saveFailed');
    }
  }

  async stop() {
    this.closed = true;
    this.aborter?.abort();
    await Promise.allSettled([this.operation, this.initializing]);
    this.challenge = null;
    this.record = null;
    this.printers = [];
  }
}
