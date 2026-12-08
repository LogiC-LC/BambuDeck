import localeApi from '../assets/i18n/locales.js';
import { ConfigStore, inspectorKey, normalizePrinter, normalizeSettings } from './config.js';
import { CloudAccount } from './cloud/account.js';
import { Registry } from './registry.js';
import { uuid } from './host.js';
import { actions, displayModel, labels, renderKey, svgData } from './render.js';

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
  constructor(host, { store = new ConfigStore(), sessionFactory, key = inspectorKey(),
    diagnostic = () => {}, cloud = {}, language } = {}) {
    this.host = host;
    this.store = store;
    this.language = localeApi.normalize(language);
    this.key = key;
    this.diagnostic = diagnostic;
    this.instances = new Map();
    this.tests = new Set();
    this.cloud = new CloudAccount(store, { ...cloud, diagnostic, change: () => {
      if (this.closed) return;
      this.sync();
      this.paint();
    } });
    this.registry = new Registry({ sessionFactory, diagnostic,
      onAuthorization: (reason) => this.cloud.invalidate(reason), onFinish: (serial) => {
      if (this.idsInUse().some((id) => this.registry.byId.get(id) === serial)) {
        this.host.toast(labels[this.language].done);
      }
    } });
    this.handleMessage = (data) => this.receive(data);
    this.host.on('message', this.handleMessage);
    if (this.cloudMode) void this.cloud.initialize();
  }

  get cloudMode() {
    return this.store.settings.mode === 'cloud';
  }

  get primaryId() {
    return this.cloudMode ? 'cloud' : this.store.settings.printers[0]?.id || 'primary';
  }

  printerId(instance) {
    return this.cloudMode ? this.primaryId : instance.printerId || this.primaryId;
  }

  printersInMode() {
    const cloud = this.cloud.printer();
    return this.cloudMode ? (cloud ? [cloud] : []) : this.store.settings.printers;
  }

  idsInUse() {
    return [...this.instances.values()].map((instance) => this.printerId(instance));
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
    const ids = new Set([...this.idsInUse(), ...[...this.tests].map(({ id }) => id)]);
    this.registry.sync(this.printersInMode(), ids);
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
      this.paint();
      this.schedule();
    }, interval);
  }

  paint() {
    const { language } = this;
    const views = new Map();
    for (const instance of this.instances.values()) {
      if (!instance.active) continue;
      const id = this.printerId(instance);
      if (!views.has(id)) views.set(id, this.registry.get(id)?.session?.view() || this.emptyView());
      const model = displayModel(instance.action, views.get(id), language);
      const signature = JSON.stringify([language, model]);
      if (signature === instance.signature) continue;
      const image = svgData(renderKey(instance.action, model, language));
      if (this.host.setBaseDataIcon(instance.context, image)) instance.signature = signature;
    }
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
      if (!instance?.active || instance.action !== 'reconnect') return;
      const now = Date.now();
      if (now - (instance.lastPress ?? 0) < 600) return;
      instance.lastPress = now;
      this.registry.get(this.printerId(instance))?.session?.reconnect();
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
    const printerId = typeof settings?.printerId === 'string' ? settings.printerId : old?.printerId;
    const same = old && old.context.key === context.key && old.printerId === printerId && old.active === active;
    this.instances.set(key, {
      action: context.uuid.slice(uuid.length + 1), context, printerId, active,
      signature: same ? old.signature : undefined, lastPress: old?.lastPress
    });
    this.sync();
    this.paint();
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
        cloud: this.cloud.view(identity(context))
      });
      if (this.store.settings.cloud?.key && !this.cloud.record) void this.cloud.initialize().then(reply);
      else reply();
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
          mode: this.store.settings.mode });
      });
    }
  }

  save(context, payload) {
    const previous = this.store.settings.printers[0];
    const sameSerial = previous?.serial === String(payload.printer?.serial).trim().toUpperCase();
    const code = payload.ciphertext === undefined
      ? sameSerial ? previous?.accessCode : undefined
      : this.key.decrypt(payload.ciphertext);
    const { printer, error } = normalizePrinter({ ...payload.printer, id: previous?.id || 'primary' }, code);
    if (error) {
      this.reply(context, 'result', { result: error });
      return;
    }
    if (!Number.isInteger(payload.refreshMs) || payload.refreshMs < 500 || payload.refreshMs > 5000) {
      this.reply(context, 'result', { result: 'invalidRefresh' });
      return;
    }
    const next = normalizeSettings({
      ...this.store.settings, mode: 'lan',
      printers: [printer, ...this.store.settings.printers.slice(1)],
      refreshMs: payload.refreshMs
    });
    try {
      this.store.save(next);
    } catch {
      this.diagnostic('settings.writeFailed');
      this.reply(context, 'result', { result: 'saveFailed' });
      return;
    }
    this.sync();
    this.paint();
    this.diagnostic('settings.saved');
    this.reply(context, 'settings', { ...this.store.view(), result: 'saved', cloud: this.cloud.view(identity(context)) });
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
      const result = slot === this.registry.get(request.id) && slot?.session?.running
        ? await slot.session.test() : 'changed';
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
    clearTimeout(this.timer);
    this.timer = null;
    this.instances.clear();
    this.tests.clear();
    await Promise.all([this.cloud.stop(), this.registry.stop()]);
  }
}
