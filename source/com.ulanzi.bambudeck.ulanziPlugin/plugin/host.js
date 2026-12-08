// Adapted from Ulanzi plugin-common-node 3.1.0, Apache-2.0.
// This adapter keeps the documented wire format and omits payload logging.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export const uuid = 'com.ulanzi.ulanzistudio.bambudeck';

export class Host extends EventEmitter {
  constructor(address, port) {
    super();
    const hostname = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
    this.socket = new WebSocket(`ws://${hostname}:${port}`, { maxPayload: 512 * 1024 });
    this.socket.on('open', () => this.send({ cmd: 'connected', code: 0 }));
    this.socket.on('error', () => {});
    this.socket.on('close', () => this.emit('disconnect'));
    this.socket.on('message', (bytes) => this.receive(bytes));
  }

  receive(bytes) {
    let data;
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      return;
    }
    if (!data || typeof data.cmd !== 'string' || (data.code !== undefined && data.cmdType !== 'REQUEST')) return;
    const { cmd, uuid: action, key, actionid, requestId } = data;
    // Acknowledge routing metadata only. The host retains the request payload.
    this.send({ cmd, uuid: action ?? uuid, key, actionid, requestId, code: 0 });
    this.emit('message', data);
  }

  send(data) {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ uuid, ...data }));
    return true;
  }

  setBaseDataIcon(context, data) {
    return this.send({ cmd: 'state', param: { statelist: [
      { ...context, type: 1, data, textData: '', showtext: false }
    ] } });
  }

  sendToPropertyInspector(context, payload) {
    return this.send({ cmd: 'sendToPropertyInspector', ...context, payload });
  }

  toast(msg) {
    this.send({ cmd: 'toast', msg });
  }

  close() {
    this.socket.terminate();
  }
}
