// Adapted from Ulanzi plugin-common-node 3.1.0, Apache-2.0.
// This adapter keeps the documented wire format and omits payload logging.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export const uuid = 'com.ulanzi.ulanzistudio.bambudeck';

export class Host extends EventEmitter {
  constructor(address, port, diagnostic = () => {}) {
    super();
    this.state = 'connecting';
    this.connectedAt = null;
    this.lastMessageAt = null;
    this.lastSendAt = null;
    const hostname = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
    this.url = `ws://${hostname}:${port}`;
    this.diagnostic = diagnostic;
    this.connect(1);
  }

  connect(attempt) {
    this.diagnostic('host.connecting', { attempt });
    this.socket = new WebSocket(this.url, { maxPayload: 512 * 1024, handshakeTimeout: 4000 });
    this.socket.on('open', () => {
      this.state = 'open';
      this.connectedAt = Date.now();
      if (attempt > 1) this.diagnostic('init.recovered', { stage: 'host', attempt });
      const sent = this.send({ cmd: 'connected', code: 0 });
      this.diagnostic('host.registration', { result: sent ? 'sent' : 'failed' });
      if (!sent) return this.socket.terminate();
      this.emit('connect');
    });
    this.socket.on('error', (error) => {
      if (error?.message === 'Opening handshake has timed out') this.diagnostic('init.timeout', { stage: 'host', attempt });
      this.emit('socketError', { code: error?.code });
    });
    this.socket.on('close', () => {
      this.state = 'closed';
      if (!this.closing && this.connectedAt === null && attempt < 3) {
        this.diagnostic('init.retry', { stage: 'host', attempt: attempt + 1 });
        this.retry = setTimeout(() => this.connect(attempt + 1), 500 * attempt);
        return;
      }
      if (!this.connectedAt && !this.closing) this.diagnostic('init.failed', { stage: 'host', attempt });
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
    if (!data || typeof data.cmd !== 'string') return;
    if (data.cmd === 'connected') {
      if (data.code != null) this.diagnostic('host.registration', { result: data.code === 0 ? 'confirmed' : 'rejected' });
      return;
    }
    // Some hosts deliver lifecycle notifications with code=0. Never echo a notification.
    const notify = data.cmdType === 'NOTIFY';
    if (notify) {
      if (data.code != null && data.code !== 0) return;
      if (data.code === undefined || ['add', 'setactive', 'clear', 'didReceiveSettings', 'paramfromapp'].includes(data.cmd)
          || (data.cmd === 'sendToPlugin' && ['load', 'devices.status'].includes((data.payload ?? data.param)?.type))) {
        this.emit('message', data);
      }
      return;
    }
    if (data.code !== undefined && data.cmdType !== 'REQUEST') return;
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
    this.closing = true;
    clearTimeout(this.retry);
    this.state = 'closed';
    this.socket.terminate();
  }
}
