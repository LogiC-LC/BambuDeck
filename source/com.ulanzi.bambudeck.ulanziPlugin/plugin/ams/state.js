const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const entries = (value) => Array.isArray(value) ? value.filter(object) : [];
const has = (value, key) => Object.hasOwn(value, key);
const fields = (source, keys) => Object.fromEntries(keys.filter((key) => has(source, key)).map((key) => [key, source[key]]));
const ordered = (map) => [...map.entries()].sort(([a], [b]) => a - b);

function numeric(value, maximum, integer = true) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= maximum && (!integer || Number.isInteger(n)) ? n : null;
}

function bitmap(value) {
  return typeof value === 'string' && /^[a-f0-9]+$/i.test(value) ? BigInt(`0x${value}`) : null;
}

function spool(state) {
  const n = numeric(state, 0xffffffff);
  return n === null ? null : Boolean(n & 1);
}

function location(unit, tray) {
  return unit === 255 ? { kind: 'none' } : unit === 254 ? { kind: 'external', tray }
    : { kind: 'tray', unit, tray };
}

function reading(record, field, maximum) {
  return numeric(record[field], maximum, false);
}

function environment(record) {
  return {
    temperature: reading(record, 'temp', 150), humidity: reading(record, 'humidity_raw', 100),
    level: numeric(record.humidity, 5), drying: numeric(record.dry_time, 10080)
  };
}

function filament(record, exists, homeFlag) {
  const type = typeof record.tray_type === 'string' ? record.tray_type.trim().slice(0, 30) : '';
  const brand = typeof record.tray_sub_brands === 'string' ? record.tray_sub_brands.trim().slice(0, 30) : '';
  const state = numeric(record.state, 0xffffffff);
  const present = spool(state) ?? exists ?? Boolean(type);
  const stable = state === null ? null : present && (state <= 3 ? state === 3 : Boolean(state & 8));
  const rawColor = [record.tray_color, record.cols?.[0]].find((item) => typeof item === 'string' && /^(?:[a-f\d]{6}|[a-f\d]{8})$/i.test(item));
  const remain = homeFlag !== null && !(homeFlag & 0x80) ? null : numeric(record.remain, 100) || null;
  return {
    present, stable,
    status: !present ? 'empty' : !type ? 'unknown-type' : remain === null ? 'unknown-remain' : 'loaded',
    type: present ? brand || type : '', color: present && rawColor ? `#${rawColor.slice(0, 6).toUpperCase()}` : null,
    remain: present ? remain : null
  };
}

const trayFields = ['state', 'tray_type', 'tray_sub_brands', 'tray_color', 'cols', 'remain'];
const environmentFields = ['humidity', 'humidity_raw', 'temp', 'dry_time'];

function mergeTray(map, id, delta) {
  let old = map.get(id) ?? {};
  const patch = fields(delta, trayFields);
  if (spool(patch.state) === false || (has(patch, 'tray_type') && !patch.tray_type && old.tray_type)
      || (patch.tray_type && old.tray_type && patch.tray_type !== old.tray_type)) old = {};
  map.set(id, { ...old, ...patch });
}

export class AmsState {
  units = new Map();
  external = new Map();
  feeds = new Map();
  unitFlags = {};
  activeExtruder = null;
  cached = undefined;

  merge(print, full = false) {
    let changed = false;
    const ams = print.ams;
    if (object(ams)) {
      const flags = fields(ams, ['tray_exist_bits', 'ams_exist_bits', 'tray_now']);
      changed = Array.isArray(ams.ams) || Object.keys(flags).length > 0;
      const oldBits = bitmap(this.unitFlags.tray_exist_bits);
      Object.assign(this.unitFlags, flags);
      const newBits = bitmap(this.unitFlags.tray_exist_bits);
      const unitBits = bitmap(this.unitFlags.ams_exist_bits);
      // The classic bitmap addresses 4 slots per standard unit. Extended units report tray state directly.
      if (newBits !== null && oldBits !== newBits) {
        for (const [unitId, unit] of this.units) {
          if (unitId >= 20) continue;
          for (const [trayId, tray] of unit.trays) {
            if (trayId > 3) continue;
            const mask = 1n << BigInt(unitId * 4 + trayId);
            if (!(newBits & mask) || (oldBits !== null && !(oldBits & mask))) {
              if (spool(tray.state) === null) unit.trays.set(trayId, {});
            }
          }
        }
      }
      if (Array.isArray(ams.ams)) {
        if (full) this.units.clear();
        for (const entry of entries(ams.ams)) {
          const id = numeric(entry.id, Number.MAX_SAFE_INTEGER);
          if (id === null) continue;
          const unit = this.units.get(id) ?? { trays: new Map(), zones: new Map() };
          Object.assign(unit, fields(entry, [...environmentFields, 'home_flag']));
          for (const tray of entries(entry.tray)) {
            const trayId = numeric(tray.id, Number.MAX_SAFE_INTEGER);
            if (trayId !== null) mergeTray(unit.trays, trayId, tray);
          }
          for (const zone of entries(entry.zone_info)) {
            const zoneId = numeric(zone.zone_id ?? zone.id, Number.MAX_SAFE_INTEGER);
            if (zoneId !== null) unit.zones.set(zoneId, { ...unit.zones.get(zoneId), ...fields(zone, environmentFields) });
          }
          this.units.set(id, unit);
        }
      }
      if (unitBits !== null && has(ams, 'ams_exist_bits')) {
        for (const id of this.units.keys()) {
          if (id < 20 && !(unitBits & (1n << BigInt(id)))) this.units.delete(id);
        }
      }
    }
    if (Array.isArray(print.vir_slot)) {
      changed = true;
      if (full) this.external.clear();
      for (const entry of entries(print.vir_slot)) {
        const id = numeric(entry.id, Number.MAX_SAFE_INTEGER);
        if (id !== null) mergeTray(this.external, id, entry);
      }
    } else if (object(print.vt_tray)) {
      changed = true;
      if (full) this.external.clear();
      mergeTray(this.external, numeric(print.vt_tray.id, 255) ?? 254, print.vt_tray);
    }
    const extruder = print.extruder;
    const state = numeric(extruder?.state, 0xffffffff);
    if (state !== null) {
      changed ||= this.activeExtruder !== ((state >>> 4) & 15);
      this.activeExtruder = (state >>> 4) & 15;
    }
    for (const entry of entries(extruder?.info)) {
      const id = numeric(entry.id, 255) ?? (extruder.info.length === 1 ? 0 : null);
      if (id === null || !has(entry, 'snow')) continue;
      const snow = numeric(entry.snow, 0xffff);
      if (snow === null) this.feeds.delete(id);
      else this.feeds.set(id, snow);
      changed = true;
    }
    if (changed) this.cached = undefined;
    return changed;
  }

  snapshot() {
    if (this.cached) return this.cached;
    const trayBits = bitmap(this.unitFlags.tray_exist_bits);
    const units = ordered(this.units).map(([id, unit]) => {
      const homeFlag = numeric(unit.home_flag, 0xffffffff);
      const trays = ordered(unit.trays).map(([tray, raw]) => {
        const exists = trayBits !== null && id < 20 && tray < 4
          ? Boolean(trayBits & (1n << BigInt(id * 4 + tray))) : null;
        return { tray, ...filament(raw, exists, homeFlag) };
      });
      return { id, trays, ...environment(unit), zones: ordered(unit.zones).map(([id, zone]) => ({ id, ...environment(zone) })) };
    });
    const external = ordered(this.external).map(([tray, raw]) => ({ tray, ...filament(raw, null, null) }));
    const snow = this.feeds.get(this.activeExtruder ?? 0);
    const reported = numeric(this.unitFlags.tray_now, 255);
    const current = snow !== undefined ? { ...location(snow === 255 ? 255 : snow >>> 8, snow & 255), source: 'feed' }
      : reported === null ? null : { ...location(reported >= 80 ? reported : reported >>> 2, reported >= 80 ? 0 : reported & 3), source: 'loaded' };
    return (this.cached = { units, external, current });
  }
}
