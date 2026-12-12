import { AmsState } from './ams/state.js';

const phases = new Map([
  ['IDLE', 'idle'], ['RUNNING', 'printing'], ['PAUSE', 'paused'],
  ['PREPARE', 'preparing'], ['FINISH', 'finished'], ['FAILED', 'fault'],
  ['UNKNOWN', 'unknown']
]);
const dualPrefixes = new Set(['094', '239', '31B', '20P']);
const auxiliaryStatusKeys = [
  'wifi_signal', 'hms', 'lights_report', 'online', 'upgrade_state', 'ipcam', 'xcam',
  'stg', 'stg_cur', 'home_flag', 'spd_lvl', 'spd_mag', 'mc_print_stage', 'mc_print_sub_stage',
  'heatbreak_fan_speed', 'big_fan1_speed', 'big_fan2_speed', 'chamber_fan_speed',
  'ams_status', 'ams_rfid_status', 'hw_switch_state', 'sdcard', 'force_upgrade',
  'lifecycle', 'print_type', 'gcode_file', 'project_id', 'task_id', 'profile_id',
  'plate_id', 'mc_print_error_code', 'nozzle_diameter', 'nozzle_type', 'aux_part_fan', 'ams'
];
const numericFields = [
  ['mc_percent', 'progress', 100, true],
  ['mc_remaining_time', 'minutes', 5999, true],
  ['bed_temper', 'bed', 65535, false],
  ['bed_target_temper', 'bedTarget', 65535, false],
  ['layer_num', 'layer', 1000000, true],
  ['total_layer_num', 'totalLayers', 1000000, true],
  ['print_error', 'printError', 0xffffffff, true]
];

function number(value, max, integer) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value.trim()))) {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= max && (!integer || Number.isInteger(n)) ? n : null;
}

function hasAuxiliaryStatus(print) {
  return auxiliaryStatusKeys.some((key) => Object.hasOwn(print, key) && print[key] !== undefined);
}

export class PrinterState {
  constructor(serial) {
    this.dual = dualPrefixes.has(serial.slice(0, 3));
    this.activeNozzle = 0;
    this.nozzles = [null, null];
    this.values = {};
    this.ams = new AmsState();
    this.lastStatusAt = null;
    this.lastStatusWall = null;
    this.lastChangeAt = null;
    this.lastChangeWall = null;
    this.statusCount = 0;
    this.changeCount = 0;
    this.lastMerge = { valid: false, changed: false };
  }

  merge(frame, now, monoNow = now) {
    const print = frame?.print;
    if (!print || typeof print !== 'object' || Array.isArray(print)) {
      this.lastMerge = { valid: false, changed: false };
      return false;
    }

    const delta = {};
    for (const [field, key, max, integer] of numericFields) {
      const value = number(print[field], max, integer);
      if (value !== null) delta[key] = value;
    }
    if (typeof print.subtask_name === 'string') {
      delta.job = Array.from(print.subtask_name.trim()).slice(0, 256).join('') || null;
    }
    const phase = phases.get(print.gcode_state);
    if (phase) delta.phase = phase;

    this.mergeNozzle(print, delta);
    const chamber = number(print.chamber_temper, 65535, false);
    const ctc = number(print.ctc?.info?.temp, 0xffffffff, true)
      ?? number(print.device?.ctc?.info?.temp, 0xffffffff, true);
    if (chamber !== null) delta.chamber = chamber;
    else if (ctc !== null) delta.chamber = ctc & 0xffff;

    const pwm = number(print.fan_gear, 0xffffffff, true);
    const step = number(print.cooling_fan_speed, 15, true);
    if (pwm !== null) delta.fan = Math.round((pwm & 0xff) * 100 / 255);
    else if (step !== null) delta.fan = Math.round(step * 100 / 15);

    const checkAms = print.ams !== undefined || print.vir_slot !== undefined
      || print.vt_tray !== undefined || print.extruder !== undefined;
    const prevAms = checkAms ? JSON.stringify(this.ams.snapshot()) : null;
    const amsTouched = this.ams.merge(print, print.command === 'push_status' && String(print.msg) === '0');
    const amsChanged = amsTouched && JSON.stringify(this.ams.snapshot()) !== prevAms;

    const nonStatusCommand = typeof print.command === 'string' && print.command !== 'push_status';
    const hasDelta = Object.keys(delta).length > 0;
    const validStatus = hasDelta || amsTouched || print.command === 'push_status'
      || (!nonStatusCommand && hasAuxiliaryStatus(print));
    if (!validStatus) {
      this.lastMerge = { valid: false, changed: false };
      return false;
    }

    // Anchor ETA to a meaningful change so identical/delta reports don't move the deadline.
    if (delta.minutes !== undefined && (
      delta.minutes !== this.values.minutes ||
      (delta.job !== undefined && delta.job !== this.values.job) ||
      (delta.phase === 'printing' && this.values.phase === 'paused')
    )) {
      delta.eta = now + delta.minutes * 60000;
    }

    let valuesChanged = false;
    for (const [key, value] of Object.entries(delta)) {
      if (!Object.is(this.values[key], value)) {
        valuesChanged = true;
        break;
      }
    }
    if (hasDelta) Object.assign(this.values, delta);

    const changed = valuesChanged || amsChanged;
    this.lastStatusAt = monoNow;
    this.lastStatusWall = now;
    this.statusCount += 1;
    if (changed) {
      this.lastChangeAt = monoNow;
      this.lastChangeWall = now;
      this.changeCount += 1;
    }
    this.lastMerge = { valid: true, changed };
    return true;
  }

  freshness(now, { readyAt = null, staleMs } = {}) {
    const anchor = this.lastStatusAt ?? readyAt;
    if (anchor === null) return 'waiting';
    if (now - anchor >= staleMs) return 'stale';
    return this.lastStatusAt === null ? 'waiting' : 'live';
  }

  staleDuration(now, { readyAt = null, staleMs } = {}) {
    const anchor = this.lastStatusAt ?? readyAt;
    if (anchor === null) return 0;
    const elapsed = now - anchor;
    return elapsed >= staleMs ? Math.max(0, Math.round(elapsed - staleMs)) : 0;
  }

  mergeNozzle(print, delta) {
    const info = Array.isArray(print.extruder?.info) ? print.extruder.info : [];
    const wasDual = this.dual;
    this.dual ||= info.length >= 2;
    if (!this.dual) {
      const current = number(print.nozzle_temper, 65535, false);
      const target = number(print.nozzle_target_temper, 65535, false);
      if (current !== null) delta.nozzle = current;
      if (target !== null) delta.nozzleTarget = target;
      return;
    }

    const state = number(print.extruder?.state, 0xffffffff, true);
    const active = state === null ? this.activeNozzle : ((state >>> 4) & 0xf);
    const previous = this.activeNozzle;
    this.activeNozzle = active <= 1 ? active : 0;
    let updated = false;
    for (const entry of info) {
      const id = number(entry?.id, 1, true);
      const temp = number(entry?.temp, 0xffffffff, true);
      if (id === null || temp === null) continue;
      this.nozzles[id] = temp;
      updated ||= id === this.activeNozzle;
    }
    if (updated || this.activeNozzle !== previous || !wasDual) {
      const packed = this.nozzles[this.activeNozzle];
      delta.nozzle = packed === null ? null : packed & 0xffff;
      delta.nozzleTarget = packed === null ? null : packed >>> 16;
    }
  }

  snapshot() {
    const { phase, printError } = this.values;
    return { ...this.values, ams: this.ams.snapshot(), phase: printError > 0 && phase !== 'finished' ? 'fault' : phase };
  }
}
