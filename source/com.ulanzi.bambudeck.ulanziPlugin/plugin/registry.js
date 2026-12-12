import { CloudAccountSession, LanPrinterSession } from './session.js';

function sameConnection(a, b) {
  if (!a || a.mode !== b.mode) return false;
  return b.mode === 'cloud' ? a.region === b.region && a.token === b.token && a.username === b.username
    : a.ip === b.ip && a.accessCode === b.accessCode;
}

export class Registry {
  constructor({ sessionFactory, cloudSessionFactory, onFinish = () => {}, onAuthorization = () => {}, onChange = () => {}, diagnostic = () => {} } = {}) {
    const cloudGuards = new Map();
    this.sharedCloud = cloudSessionFactory ?? (!sessionFactory ? (printer) => {
      const account = `${printer.region}:${printer.username}`;
      if (!cloudGuards.has(account)) cloudGuards.set(account, {});
      return new CloudAccountSession(printer, { guard: cloudGuards.get(account) });
    } : null);
    this.sessionFactory = sessionFactory ?? ((printer) => new LanPrinterSession(printer));
    this.onAuthorization = onAuthorization;
    this.onFinish = onFinish;
    this.onChange = onChange;
    this.diagnostic = diagnostic;
    this.slots = new Map();
    this.byId = new Map();
  }

  sync(printers, referencedIds, activeId) {
    const cloud = this.sharedCloud ? printers.filter(({ mode }) => mode === 'cloud') : [];
    const local = this.sharedCloud ? printers.filter(({ mode }) => mode !== 'cloud') : printers;
    const activeSerial = printers.find(({ id }) => id === activeId)?.serial;
    this.cloudIds = new Map(cloud.map(({ id, serial }) => [id, serial]));
    this.compatCloudId = printers.find(({ id, mode }) => id === activeId && mode === 'cloud')?.id;
    if (cloud.length && referencedIds.size) {
      this.syncLocal(local, referencedIds);
      const previous = this.cloudSlot;
      if (!sameConnection(previous?.printer, cloud[0])) {
        const session = this.sharedCloud(cloud[0]);
        const slot = { session, printer: cloud[0] };
        this.cloudSlot = slot;
        session.on('finished', this.onFinish);
        session.on('diagnostic', this.diagnostic);
        session.on('change', this.onChange);
        session.on('authorization', (reason) => queueMicrotask(() => {
          if (this.cloudSlot === slot) this.onAuthorization(reason);
        }));
        const retired = [...this.slots.values()].map(({ ready }) => ready);
        const dependencies = [...retired, this.cloudRetirement, previous?.ready, previous?.session.stop()];
        slot.ready = Promise.all(dependencies).then(() => {
          if (this.cloudSlot === slot) session.start();
        });
      }
      this.cloudSlot.session.update(cloud, activeSerial);
      return;
    }
    if (this.cloudSlot) {
      const { session, ready } = this.cloudSlot;
      this.cloudSlot = null;
      const retirement = Promise.all([ready, session.stop()]);
      this.cloudRetirement = retirement;
      retirement.then(() => {
        if (this.cloudRetirement === retirement) this.cloudRetirement = null;
      });
    }
    this.syncLocal(local, referencedIds, this.cloudRetirement);
  }

  syncLocal(printers, referencedIds, transportRetirement) {
    const byId = new Map(printers.map((printer) => [printer.id, printer.serial]));
    const desired = new Map();
    for (const printer of printers) {
      if (referencedIds.has(printer.id) && !desired.has(printer.serial)) desired.set(printer.serial, printer);
    }
    this.byId = byId;

    for (const serial of new Set([...this.slots.keys(), ...desired.keys()])) {
      const previous = this.slots.get(serial);
      const printer = desired.get(serial);
      if (printer && sameConnection(previous?.printer, printer)) continue;
      if (!printer && !previous?.session) continue;

      const stopped = previous?.session?.stop();
      if (!printer) {
        const retired = { ready: Promise.all([previous?.ready, stopped]) };
        this.slots.set(serial, retired);
        retired.ready.then(() => {
          if (this.slots.get(serial) === retired) this.slots.delete(serial);
        });
        continue;
      }
      const session = this.sessionFactory(printer);
      const slot = { session, printer };
      session.on('finished', () => this.onFinish(serial));
      session.on('diagnostic', this.diagnostic);
      session.on('change', () => this.onChange(serial));
      session.on('authorization', (reason) => queueMicrotask(() => {
        if (this.slots.get(serial) === slot) this.onAuthorization(reason);
      }));
      this.slots.set(serial, slot);
      if (previous || transportRetirement) {
        slot.ready = Promise.all([previous?.ready, stopped, transportRetirement]).then(() => {
          if (this.slots.get(serial) === slot) session.start();
        });
      } else {
        session.start();
        slot.ready = Promise.resolve();
      }
    }
  }

  get(id) {
    const deviceId = id === 'cloud' ? this.compatCloudId : id;
    const serial = this.cloudIds?.get(deviceId);
    if (serial && this.cloudSlot) {
      const { session, ready } = this.cloudSlot;
      return { session: session.reports.get(serial), ready };
    }
    return this.slots.get(this.byId.get(deviceId));
  }

  diagnostics() {
    const entries = [];
    if (this.cloudSlot?.session?.reports) {
      let index = 0;
      for (const report of this.cloudSlot.session.reports.values()) {
        if (typeof report.diagnosticSnapshot === 'function') {
          entries.push(report.diagnosticSnapshot({ deviceIndex: index++ }));
        }
      }
    }
    let localIndex = entries.length;
    for (const slot of this.slots.values()) {
      if (typeof slot.session?.diagnosticSnapshot === 'function') {
        entries.push(slot.session.diagnosticSnapshot({ deviceIndex: localIndex++ }));
      }
    }
    return entries;
  }

  async stop() {
    const slots = [...this.slots.values()];
    this.slots.clear();
    this.byId.clear();
    const cloud = this.cloudSlot;
    this.cloudSlot = null;
    await Promise.all([...slots.flatMap(({ ready, session }) => [ready, session?.stop()]),
      cloud?.ready, cloud?.session.stop(), this.cloudRetirement]);
  }
}
