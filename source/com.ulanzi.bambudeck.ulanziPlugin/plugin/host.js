// Adapted from Ulanzi plugin-common-node 3.1.0, Apache-2.0.
// This adapter keeps the documented wire format and omits payload logging.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export const uuid = 'com.ulanzi.ulanzistudio.bambudeck';

export class Host extends EventEmitter {
  constructor(address, port) {
    super();
    this.state = 'connecting';
    this.connectedAt = null;
    this.lastMessageAt = null;
    this.lastSendAt = null;
    const hostname = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
    this.socket = new WebSocket(`ws://${hostname}:${port}`, { maxPayload: 512 * 1024 });
    this.socket.on('open', () => {
      this.state = 'open';
      this.connectedAt = Date.now();
      this.send({ cmd: 'connected', code: 0 });
      this.emit('connect');
    });
    this.socket.on('error', (error) => {
      this.emit('socketError', { code: error?.code });
    });
    this.socket.on('close', () => {
      this.state = 'closed';
      this.emit('disconnect');
    });
    this.socket.on('message', (bytes) => this.receive(bytes));
  }

  status() {
    const ready = this.socket?.readyState;
    const state = ready === WebSocket.OPEN ? 'open' : ready === WebSocket.CONNECTING ? 'connecting' : 'closed';
    return {
      state,
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
      lastSendAt: this.lastSendAt
    };
  }

  receive(bytes) {
    let data;
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      return;
    }
    this.lastMessageAt = Date.now();
    if (!data || typeof data.cmd !== 'string' || (data.code !== undefined && data.cmdType !== 'REQUEST')) return;
    const { cmd, uuid: action, key, actionid, requestId } = data;
    // Acknowledge routing metadata only. The host retains the request payload.
    this.send({ cmd, uuid: action ?? uuid, key, actionid, requestId, code: 0 });
    this.emit('message', data);
  }

  send(data) {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    try {
      this.socket.send(JSON.stringify({ uuid, ...data }));
      this.lastSendAt = Date.now();
      return true;
    } catch {
      return false;
    }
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
    this.state = 'closed';
    this.socket.terminate();
  }
}
