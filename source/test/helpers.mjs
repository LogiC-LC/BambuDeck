import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { timing } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';

export const syntheticCode = () => randomBytes(4).toString('hex');
export const printer = (fields = {}) => ({ id: 'primary', name: '演示机', ip: '127.0.0.1',
  serial: 'SIMULATOR001', accessCode: syntheticCode(), ...fields });

export const frame = {
  print: { mc_percent: 68, mc_remaining_time: 85, nozzle_temper: 219.6,
    nozzle_target_temper: 220, bed_temper: 59.6, bed_target_temper: 60,
    chamber_temper: 36, layer_num: 142, total_layer_num: 210, fan_gear: 204,
    gcode_state: 'RUNNING', subtask_name: '机械臂支架_测试件' }
};

export class Clock {
  time = 0;
  timers = new Map();
  id = 0;
  now = () => this.time;
  wall = () => Date.UTC(2026, 11, 8) + this.time;
  setTimeout = (callback, delay) => {
    this.timers.set(++this.id, { callback, when: this.time + delay });
    return this.id;
  };
  clearTimeout = (id) => this.timers.delete(id);
  advance(delay) {
    const until = this.time + delay;
    while (true) {
      const next = [...this.timers.entries()].sort((a, b) => a[1].when - b[1].when)[0];
      if (!next || next[1].when > until) break;
      this.time = next[1].when;
      this.timers.delete(next[0]);
      next[1].callback();
    }
    this.time = until;
  }
}

export class FakeMqtt extends EventEmitter {
  connected = false;
  sent = [];
  subscribe(topic, settings, done) {
    this.report = topic;
    this.subscribeQos = settings.qos;
    done(null, [{ qos: 0 }]);
  }
  publish(topic, payload, flags) {
    this.sent.push({ topic, payload: JSON.parse(payload), flags });
  }
  online() {
    this.connected = true;
    this.emit('packetreceive', { cmd: 'connack' });
    this.emit('connect');
  }
  message(json, topic = this.report, retain = false) {
    this.emit('packetreceive', { cmd: 'publish' });
    this.emit('message', topic, Buffer.from(typeof json === 'string' ? json : JSON.stringify(json)), { retain });
  }
  end(_force, _opts, done) {
    this.ended = true;
    this.connected = false;
    done();
  }
}

export function fakeMqtt() {
  const clients = [];
  return {
    clients, clock: new Clock(), schedule: timing,
    connect(options) {
      const client = new FakeMqtt();
      client.options = options;
      clients.push(client);
      return client;
    }
  };
}

export const flush = () => new Promise((resolve) => setImmediate(resolve));

export async function until(predicate, limit = 4000) {
  const expires = Date.now() + limit;
  while (Date.now() < expires) {
    const result = predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Expected simulator condition did not arrive');
}
