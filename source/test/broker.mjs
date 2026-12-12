import { once } from 'node:events';
import { createServer } from 'node:tls';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { frame, syntheticCode } from './helpers.mjs';

const require = createRequire(new URL('../com.ulanzi.bambudeck.ulanziPlugin/package.json', import.meta.url));
const mqttPacket = require('mqtt-packet');

export async function broker({ port = 0, serial = 'SIMULATOR001', accessCode = syntheticCode(), username = 'bblp', serials = [serial], maxTopics = Infinity } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-mqtt-test-'));
  const cert = join(dir, 'cert.pem');
  const key = join(dir, 'key.pem');
  let server;
  let certificate;
  const peers = new Map();
  const requests = [];
  const metrics = { accepted: 0, peak: 0, pings: 0, protocolOk: true };
  let silent = false;
  let ignorePushall = false;
  const report = (id) => `device/${id}/report`;
  const allowed = new Set(serials.map(report));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=Bambu-Deck-Simulator', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    certificate = readFileSync(cert);
    server = createServer({ key: readFileSync(key), cert: certificate }, (socket) => {
      const peer = new Set();
      const parser = mqttPacket.parser({ protocolVersion: 4 });
      const reply = (packet) => {
        if (!socket.destroyed) socket.write(mqttPacket.generate(packet, { protocolVersion: 4 }));
      };
      socket.on('data', (bytes) => parser.parse(bytes));
      socket.on('error', () => {});
      socket.on('close', () => peers.delete(socket));
      parser.on('error', () => { metrics.protocolOk = false; socket.destroy(); });
      parser.on('packet', (packet) => {
        if (packet.cmd === 'connect') {
          if (packet.username !== username || packet.password?.toString() !== accessCode) {
            reply({ cmd: 'connack', returnCode: 5 });
            return;
          }
          metrics.protocolOk &&= packet.protocolVersion === 4 && packet.clean;
          peers.set(socket, peer);
          metrics.accepted += 1;
          metrics.peak = Math.max(metrics.peak, peers.size);
          reply({ cmd: 'connack', returnCode: 0 });
        } else if (packet.cmd === 'subscribe') {
          const granted = packet.subscriptions.map(({ topic, qos }) => {
            const valid = allowed.has(topic) && qos === 0;
            metrics.protocolOk &&= valid;
            if (!valid || (peer.size >= maxTopics && !peer.has(topic))) return 128;
            peer.add(topic);
            return 0;
          });
          reply({ cmd: 'suback', messageId: packet.messageId, granted });
        } else if (packet.cmd === 'unsubscribe') {
          for (const topic of packet.unsubscriptions) peer.delete(topic);
          reply({ cmd: 'unsuback', messageId: packet.messageId });
        } else if (packet.cmd === 'pingreq') {
          metrics.pings += 1;
          if (!silent) reply({ cmd: 'pingresp' });
        } else if (packet.cmd === 'publish') {
          const payload = JSON.parse(packet.payload.toString());
          requests.push(payload);
          const topic = packet.topic.replace(/\/request$/, '/report');
          metrics.protocolOk &&= allowed.has(topic) && packet.qos === 0
            && packet.retain === false && Object.keys(payload).length === 1
            && payload.pushing?.command === 'pushall' && payload.pushing?.version === 1
            && payload.pushing?.push_target === 1;
          if (!silent && !ignorePushall && peer.has(topic)) reply({ cmd: 'publish', qos: 0, topic, payload: JSON.stringify(frame) });
        } else if (packet.cmd === 'disconnect') {
          socket.end();
        } else {
          metrics.protocolOk = false;
        }
      });
    });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
  return {
    port: server.address().port, accessCode, serial, certificate, metrics, requests,
    live: () => peers.size,
    mute(value) { silent = value; },
    dropPushall(value) { ignorePushall = value; },
    emit(message, id = serial) {
      const topic = report(id);
      for (const [socket, subscriptions] of peers) {
        if (subscriptions.has(topic) && !socket.destroyed) socket.write(mqttPacket.generate({ cmd: 'publish',
          qos: 0, topic, payload: typeof message === 'string' ? message : JSON.stringify(message) }));
      }
    },
    async stop() {
      for (const socket of peers.keys()) socket.destroy();
      server.close();
      await once(server, 'close');
    }
  };
}
