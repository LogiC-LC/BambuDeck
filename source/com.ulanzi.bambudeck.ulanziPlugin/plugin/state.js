const phases = new Map([
  ['IDLE', 'idle'], ['RUNNING', 'printing'], ['PAUSE', 'paused'],
  ['PREPARE', 'preparing'], ['FINISH', 'finished'], ['FAILED', 'fault'],
  ['UNKNOWN', 'unknown']
]);
const dualPrefixes = new Set(['094', '239', '31B', '20P']);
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

export class PrinterState {
  constructor(serial) {
    this.dual = dualPrefixes.has(serial.slice(0, 3));
    this.activeNozzle = 0;
    this.nozzles = [null, null];
    this.values = {};
  }

  merge(frame, now) {
    const print = frame?.print;
    if (!print || typeof print !== 'object' || Array.isArray(print)) return false;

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

    if (Object.keys(delta).length === 0) return false;
    // Anchor ETA to a meaningful change so identical/delta reports don't move the deadline.
    if (delta.minutes !== undefined && (
      delta.minutes !== this.values.minutes ||
      (delta.job !== undefined && delta.job !== this.values.job) ||
      (delta.phase === 'printing' && this.values.phase === 'paused')
    )) {
      delta.eta = now + delta.minutes * 60000;
    }
    Object.assign(this.values, delta);
    return true;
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
    return { ...this.values, phase: printError > 0 && phase !== 'finished' ? 'fault' : phase };
  }
}
