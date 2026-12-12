import { randomUUID } from 'node:crypto';
import localeApi from '../assets/i18n/locales.js';
import { ConfigStore, inspectorKey, normalizePrinter, normalizeSettings } from './config.js';
import { CloudAccount } from './cloud/account.js';
import { Registry } from './registry.js';
import { uuid } from './host.js';
import { actions, displayModel, labels, renderKey, svgData } from './render.js';
import { amsOverviewPageCount } from './ams/display.js';

const switchActions = new Set(['printerPrev', 'printerNext', 'printerSelect']);
const printerActions = new Set([...switchActions, 'printerCurrent']);
const knownActions = new Set(actions.map((id) => `${uuid}.${id}`));

function contextFrom(data) {
  if (!knownActions.has(data?.uuid) || typeof data.key !== 'string'
      || !['string', 'number'].includes(typeof data.actionid) || data.actionid === '') return null;
  return { uuid: data.uuid, key: data.key, actionid: data.actionid };
}

const identity = (context) => `${context.uuid}:${context.actionid}`;
const selected = (data) => data.active ?? data.param?.active ?? data.param?.isActive
  ?? (data.cmd === 'setactive' && typeof data.param === 'boolean' ? data.param : undefined);

export class Controller {
  constructor(host, { store = new ConfigStore(), sessionFactory, cloudSessionFactory, key = inspectorKey(),
    diagnostic = () => {}, cloud = {}, language, healthIntervalMs = 60000 } = {}) {
    this.host = host;
    this.store = store;
    this.language = localeApi.normalize(language);
    this.key = key;
    this.diagnostic = diagnostic;
    this.healthIntervalMs = healthIntervalMs;
    this.lastUiRefreshAt = null;
    this.lastHealthAt = 0;
    this.paintQueued = false;
    this.instances = new Map();
    this.tests = new Set();
    this.cloud = new CloudAccount(store, { ...cloud, diagnostic, change: () => {
      if (this.closed) return;
      this.sync();
      this.paint();
    } });
    this.registry = new Registry({ sessionFactory, cloudSessionFactory, diagnostic,
      onChange: () => this.requestPaint(),
      onAuthorization: (reason) => this.cloud.invalidate(reason), onFinish: (serial) => {
      if (this.idsInUse().some((id) => (this.registry.byId.get(id) ?? this.registry.cloudIds?.get(id)) === serial)) {
        this.host.toast(labels[this.language].done);
      }
    } });
    this.handleMessage = (data) => this.receive(data);
    this.handleConnect = () => {
      this.diagnostic('host.connected', { hostState: this.hostState(), lastUiRefreshAt: this.lastUiRefreshIso() });
      for (const instance of this.instances.values()) instance.signature = undefined;
      this.paint();
    };
    this.handleDisconnect = () => {
      this.diagnostic('host.disconnected', { hostState: 'closed', lastUiRefreshAt: this.lastUiRefreshIso() });
    };
    this.handleSocketError = (detail) => {
      this.diagnostic('host.error', { hostState: this.hostState(), net: detail?.code, lastUiRefreshAt: this.lastUiRefreshIso() });
    };
    this.host.on('message', this.handleMessage);
    this.host.on?.('connect', this.handleConnect);
    this.host.on?.('disconnect', this.handleDisconnect);
    this.host.on?.('socketError', this.handleSocketError);
    if (this.cloudMode) void this.cloud.initialize();
  }

  hostState() {
    if (typeof this.host.status === 'function') return this.host.status().state;
    return 'open';
  }

  lastUiRefreshIso() {
    return this.lastUiRefreshAt === null ? null : new Date(this.lastUiRefreshAt).toISOString();
  }

  requestPaint() {
    if (this.paintQueued || this.closed) return;
    this.paintQueued = true;
    queueMicrotask(() => {
      this.paintQueued = false;
      if (!this.closed) this.paint();
    });
  }

  get cloudMode() {
    return this.store.settings.mode === 'cloud';
  }

  configured() {
    const { printers, cloud } = this.store.settings;
    return this.cloudMode ? (cloud?.printers ?? []).map((printer) => ({
      ...printer, id: `cloud-${printer.serial}`, enabled: cloud.monitored.includes(printer.serial)
    })) : printers;
  }

  get primaryId() {
    const { lanActiveId, cloud } = this.store.settings;
    if (this.cloudMode) return cloud?.activeSerial ? `cloud-${cloud.activeSerial}` : undefined;
    return lanActiveId ?? this.configured().find(({ enabled }) => enabled !== false)?.id;
  }

  printerId(instance) {
    if (instance.action === 'printerSelect') return instance.options.targetId || undefined;
    if (printerActions.has(instance.action)) return this.primaryId;
    const pin = instance.options.printerId;
    return pin && pin !== 'cloud' ? pin : this.primaryId;
  }

  printersInMode() {
    return this.cloudMode ? this.cloud.connections() : this.store.settings.printers.filter(({ enabled }) => enabled !== false);
  }

  idsInUse() {
    return [...this.instances.values()].map((instance) => this.printerId(instance)).filter(Boolean);
  }

  selectPrinter(id) {
    const selected = this.configured().find((printer) => printer.id === id && printer.enabled !== false);
    if (!selected || this.primaryId === id) return Boolean(selected);
    const current = this.store.settings;
    const next = this.cloudMode ? { ...current, cloud: { ...current.cloud, activeSerial: selected.serial } }
      : { ...current, lanActiveId: id };
    if (!this.persist(next)) return false;
    this.sync();
    this.paint();
    return true;
  }

  switchPrinter(instance) {
    if (instance.action === 'printerSelect') return this.selectPrinter(instance.options.targetId);
    const ids = this.configured().filter(({ enabled }) => enabled !== false).map(({ id }) => id);
    if (!ids.length) return false;
    const index = ids.indexOf(this.primaryId);
    const step = instance.action === 'printerNext' ? 1 : -1;
    return this.selectPrinter(ids[index < 0 ? 0 : (index + step + ids.length) % ids.length]);
  }

  emptyView() {
    if (this.cloudMode) {
      const status = this.cloud.currentStatus();
      if (status === 'cloudReauth' || status === 'cloudMqttAuth') return { link: 'reauth' };
      if (status === 'cloudVault') return { link: 'blocked' };
      if (status === 'cloudLoading') return { link: 'connecting' };
    }
    return { link: 'unconfigured' };
  }

  sync() {
    const printers = this.printersInMode();
    const inUse = [...this.instances.values()].some(({ active }) => active) || this.tests.size > 0;
    const ids = new Set(inUse ? printers.map(({ id }) => id) : []);
    this.registry.sync(printers, ids, this.primaryId);
    this.schedule();
  }

  schedule() {
    const interval = this.store.settings.refreshMs;
    const active = !this.closed && [...this.instances.values()].some((instance) => instance.active);
    if (this.timer && active && this.interval === interval) return;
    clearTimeout(this.timer);
    this.timer = null;
    if (!active) return;
    this.interval = interval;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.paint();
        this.maybeEmitHealth();
      } finally {
        this.schedule();
      }
    }, interval);
  }

  maybeEmitHealth() {
    const now = Date.now();
    if (!this.healthIntervalMs || now - this.lastHealthAt < this.healthIntervalMs) return;
    this.lastHealthAt = now;
    const hostState = this.hostState();
    const lastUiRefreshAt = this.lastUiRefreshIso();
    for (const snapshot of this.registry.diagnostics()) {
      this.diagnostic('telemetry.health', { ...snapshot, hostState, lastUiRefreshAt });
    }
  }

  diagnostics() {
    const hostState = this.hostState();
    const lastUiRefreshAt = this.lastUiRefreshIso();
    return {
      hostState,
      lastUiRefreshAt,
      activeActions: [...this.instances.values()].filter(({ active }) => active).length,
      printers: this.registry.diagnostics().map((snapshot) => ({ ...snapshot, hostState, lastUiRefreshAt }))
    };
  }

  paint() {
    const { language } = this;
    const views = new Map();
    for (const instance of this.instances.values()) {
      if (!instance.active) continue;
      const id = this.printerId(instance);
      if (!views.has(id)) views.set(id, this.printerView(id));
      const view = views.get(id);
      const options = { ...instance.options, selected: id != null && id === this.primaryId, page: instance.page ?? 0 };
      const model = displayModel(instance.action, view, language, Date.now(), options);
      const signature = JSON.stringify([language, id, view.link ?? null, view.freshness ?? null, model]);
      if (signature === instance.signature) continue;
      const image = svgData(renderKey(instance.action, model, language));
      if (this.host.setBaseDataIcon(instance.context, image)) {
        instance.signature = signature;
        this.lastUiRefreshAt = Date.now();
      }
    }
  }

  printerView(id) {
    const selected = this.configured().find((printer) => printer.id === id);
    const slot = this.registry.get(id);
    if (!selected || selected.enabled === false) return { link: id ? 'unconfigured' : this.emptyView().link };
    const view = slot?.session?.view() || this.emptyView();
    return { ...view, printerName: selected.name || selected.serial };
  }

  inspectorView(context) {
    const instance = this.instances.get(identity(context));
    const id = instance ? this.printerId(instance) : this.primaryId;
    const view = this.printerView(id);
    return {
      action: context.uuid.slice(uuid.length + 1), options: instance?.options ?? {},
      ams: {
        units: view.ams?.units.map(({ id, trays, zones }) => ({ id, trays: trays.map(({ tray }) => tray), zones: zones.map(({ id }) => id) })) ?? [],
        external: view.ams?.external.map(({ tray }) => tray) ?? []
      },
      devices: this.configured().map(({ id, serial, name, enabled }) => {
        const session = this.registry.get(id)?.session;
        const { link, freshness, subscription } = session?.view() ?? {};
        const delivery = subscription === 'granted' && session.lastPrint === null ? 'noReport' : freshness;
        return { id, serial, name, enabled, link, delivery, subscription, reasonCode: session?.reasonCode ?? null };
      }),
      activeId: this.primaryId
    };
  }

  receive(data) {
    if (this.closed) return;
    if (data.cmd === 'clear') {
      if (!Array.isArray(data.param)) return;
      for (const item of data.param) {
        const context = contextFrom(item);
        if (!context) continue;
        const key = identity(context);
        if (this.instances.get(key)?.context.key === context.key) this.instances.delete(key);
      }
      this.sync();
      return;
    }
    const context = contextFrom(data);
    if (!context) return;
    if (data.cmd === 'sendToPlugin') {
      this.inspect(context, data.payload ?? data.param);
      return;
    }
    if (data.cmd === 'run' || data.cmd === 'keydown') {
      const instance = this.instances.get(identity(context));
      if (!instance?.active || instance.context.key !== context.key
          || !(switchActions.has(instance.action) || ['reconnect', 'amsOverview'].includes(instance.action))) return;
      const now = Date.now();
      if (now - (instance.lastPress ?? 0) < 600) return;
      instance.lastPress = now;
      if (switchActions.has(instance.action)) this.switchPrinter(instance);
      else if (instance.action === 'amsOverview') {
        const { ams } = this.printerView(this.printerId(instance));
        const pages = amsOverviewPageCount(ams);
        instance.page = pages > 1 ? ((instance.page ?? 0) + 1) % pages : 0;
      } else this.registry.get(this.printerId(instance))?.session?.reconnect();
      this.paint();
      return;
    }
    if (!['add', 'setactive', 'paramfromapp', 'paramfromplugin', 'didReceiveSettings'].includes(data.cmd)) return;
    const key = identity(context);
    const old = this.instances.get(key);
    const desiredActive = selected(data);
    const active = desiredActive == null ? old?.active ?? true
      : desiredActive === true || desiredActive === 1 || desiredActive === 'true' || desiredActive === '1';
    const settings = data.settings ?? data.param;
    const options = this.actionOptions(settings, old?.options);
    const same = old && old.context.key === context.key && JSON.stringify(old.options) === JSON.stringify(options)
      && old.active === active;
    const forceRepaint = data.cmd === 'add' || (data.cmd === 'setactive' && active);
    this.instances.set(key, {
      action: context.uuid.slice(uuid.length + 1), context, options, active,
      signature: same && !forceRepaint ? old.signature : undefined, lastPress: old?.lastPress, page: same ? old.page : 0
    });
    if (data.cmd === 'add' && !old) this.host.send?.({ cmd: 'getSettings', ...context });
    this.sync();
    this.paint();
  }

  actionOptions(input, options = {}) {
    const next = { ...options };
    for (const key of ['printerId', 'targetId']) {
      if (typeof input?.[key] === 'string' && /^[\w-]{0,64}$/.test(input[key])) next[key] = input[key];
    }
    for (const key of ['unit', 'tray', 'zone']) {
      if (input?.[key] === null || (Number.isSafeInteger(input?.[key]) && input[key] >= 0)) next[key] = input[key];
    }
    if (typeof input?.external === 'boolean') next.external = input.external;
    return next;
  }

  reply(context, type, fields = {}) {
    if (!this.closed) this.host.sendToPropertyInspector(context, { type, ...fields });
  }

  inspect(context, payload) {
    if (payload?.type === 'load') {
      const language = localeApi.normalize(payload.studioLanguage, this.language);
      if (this.language !== language) {
        this.language = language;
        this.paint();
      }
      const reply = () => this.reply(context, 'settings', {
        ...this.store.view(), language: this.language, publicKey: this.key.publicKey,
        cloud: this.cloud.view(identity(context)), ...this.inspectorView(context)
      });
      if (this.store.settings.cloud?.key && !this.cloud.record) void this.cloud.initialize().then(reply);
      else reply();
    } else if (payload?.type === 'devices.status') {
      const { options, ...view } = this.inspectorView(context);
      this.reply(context, 'devices', { ...view, cloud: this.cloud.view(identity(context)) });
    } else if (payload?.type === 'action.save') {
      const instance = this.instances.get(identity(context));
      if (!instance || instance.context.key !== context.key) return;
      const options = this.actionOptions(payload.options, instance.options);
      if (!this.host.send?.({ cmd: 'setSettings', ...context, settings: options })) {
        return this.reply(context, 'result', { result: 'saveFailed' });
      }
      this.instances.set(identity(context), { ...instance, options, signature: undefined, page: 0 });
      this.sync();
      this.paint();
      this.reply(context, 'actionSaved', this.inspectorView(context));
    } else if (payload?.type === 'lan.remove') {
      this.removePrinter(context, payload.id);
    } else if (payload?.type === 'save') {
      this.save(context, payload);
    } else if (payload?.type === 'test') {
      if (payload.mode && payload.mode !== this.store.settings.mode) {
        this.reply(context, 'result', { result: 'dirty' });
      } else void this.test(context);
    } else if (typeof payload?.type === 'string' && payload.type.startsWith('cloud.')) {
      const owner = identity(context);
      const secret = payload.envelope ? this.key.openEnvelope(payload.envelope) : null;
      void this.cloud.command(owner, payload.type, payload, secret).then((result) => {
        this.reply(context, 'cloudResult', { ...result, cloud: this.cloud.view(owner),
          mode: this.store.settings.mode, ...this.inspectorView(context) });
      });
    }
  }

  save(context, payload) {
    const current = this.store.settings;
    const original = current.printers;
    const previous = payload.printer?.id === '' ? null
      : original.find(({ id }) => id === (payload.printer?.id ?? current.lanActiveId)) ?? (payload.printer?.id === undefined ? original[0] : null);
    if (payload.printer?.id && !previous) return this.reply(context, 'result', { result: 'changed' });
    const sameSerial = previous?.serial === String(payload.printer?.serial).trim().toUpperCase();
    const code = payload.ciphertext === undefined
      ? sameSerial ? previous?.accessCode : undefined
      : this.key.decrypt(payload.ciphertext);
    const { printer, error } = normalizePrinter({ ...payload.printer, id: previous && sameSerial ? previous.id : `lan-${randomUUID()}` }, code);
    if (error) {
      this.reply(context, 'result', { result: error });
      return;
    }
    if (!Number.isInteger(payload.refreshMs) || payload.refreshMs < 500 || payload.refreshMs > 5000) {
      this.reply(context, 'result', { result: 'invalidRefresh' });
      return;
    }
    const duplicate = original.some(({ id, serial }) => id !== previous?.id && serial === printer.serial);
    if (duplicate) return this.reply(context, 'result', { result: 'duplicatePrinter' });
    const saved = { ...printer, enabled: payload.printer?.enabled ?? previous?.enabled ?? true };
    const printers = previous ? original.map((entry) => entry.id === previous.id ? saved : entry) : [...original, saved];
    const active = payload.activeId === '' ? current.lanActiveId : payload.activeId;
    const nextActive = active === previous?.id && previous ? saved.id : active;
    const next = normalizeSettings({
      ...current, mode: 'lan', printers,
      lanActiveId: nextActive ?? current.lanActiveId ?? saved.id, refreshMs: payload.refreshMs
    });
    this.saveReply(context, next, saved.id);
  }

  removePrinter(context, id) {
    const next = normalizeSettings({
      ...this.store.settings, printers: this.store.settings.printers.filter((printer) => printer.id !== id)
    });
    this.saveReply(context, next);
  }

  persist(next) {
    try {
      this.store.save(next);
      return true;
    } catch {
      this.diagnostic('settings.writeFailed');
      return false;
    }
  }

  saveReply(context, next, editingId) {
    if (!this.persist(next)) return this.reply(context, 'result', { result: 'saveFailed' });
    this.sync();
    this.paint();
    this.diagnostic('settings.saved');
    this.reply(context, 'settings', { ...this.store.view(), result: 'saved', editingId,
      cloud: this.cloud.view(identity(context)), ...this.inspectorView(context) });
  }

  async test(context) {
    if (!this.printersInMode().length) {
      const status = this.cloud.currentStatus();
      const result = this.cloudMode && ['cloudReauth', 'cloudMqttAuth', 'cloudVault'].includes(status) ? status : 'unconfigured';
      this.diagnostic(`mqtt.test.${result}`);
      this.reply(context, 'result', { result });
      return;
    }
    const request = { id: this.primaryId };
    this.tests.add(request);
    this.sync();
    try {
      const slot = this.registry.get(request.id);
      await slot?.ready;
      const session = slot?.session;
      const result = session && session === this.registry.get(request.id)?.session && session.running
        ? await session.test() : 'changed';
      this.diagnostic(`mqtt.test.${result}`);
      this.reply(context, 'result', { result });
    } finally {
      this.tests.delete(request);
      if (!this.closed) this.sync();
    }
  }

  async stop() {
    this.closed = true;
    this.host.off('message', this.handleMessage);
    this.host.off?.('connect', this.handleConnect);
    this.host.off?.('disconnect', this.handleDisconnect);
    this.host.off?.('socketError', this.handleSocketError);
    clearTimeout(this.timer);
    this.timer = null;
    this.instances.clear();
    this.tests.clear();
    await Promise.all([this.cloud.stop(), this.registry.stop()]);
  }
}
