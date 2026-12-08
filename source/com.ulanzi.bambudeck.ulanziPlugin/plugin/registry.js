import { CloudPrinterSession, LanPrinterSession } from './session.js';

function sameConnection(a, b) {
  if (!a || a.mode !== b.mode) return false;
  return b.mode === 'cloud' ? a.region === b.region && a.token === b.token && a.username === b.username
    : a.ip === b.ip && a.accessCode === b.accessCode;
}

export class Registry {
  constructor({ sessionFactory, onFinish = () => {}, onAuthorization = () => {}, diagnostic = () => {} } = {}) {
    const cloudGuards = new Map();
    this.sessionFactory = sessionFactory ?? ((printer) => {
      if (printer.mode !== 'cloud') return new LanPrinterSession(printer);
      if (!cloudGuards.has(printer.serial)) cloudGuards.set(printer.serial, {});
      return new CloudPrinterSession(printer, { guard: cloudGuards.get(printer.serial) });
    });
    this.onAuthorization = onAuthorization;
    this.onFinish = onFinish;
    this.diagnostic = diagnostic;
    this.slots = new Map();
    this.byId = new Map();
  }

  sync(printers, referencedIds) {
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
      session.on('authorization', (reason) => queueMicrotask(() => {
        if (this.slots.get(serial) === slot) this.onAuthorization(reason);
      }));
      this.slots.set(serial, slot);
      if (previous) {
        slot.ready = Promise.all([previous.ready, stopped]).then(() => {
          if (this.slots.get(serial) === slot) session.start();
        });
      } else {
        session.start();
        slot.ready = Promise.resolve();
      }
    }
  }

  get(id) {
    return this.slots.get(this.byId.get(id));
  }

  async stop() {
    const slots = [...this.slots.values()];
    this.slots.clear();
    this.byId.clear();
    await Promise.all(slots.flatMap(({ ready, session }) => [ready, session?.stop()]));
  }
}
