import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDecipheriv, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import { cloudRegion, isSerial } from './cloud/api.js';

export const defaults = Object.freeze({ printers: [], refreshMs: 1000 });

export function normalizePrinter(input, accessCode) {
  const ip = typeof input?.ip === 'string' ? input.ip.trim() : '';
  const serial = typeof input?.serial === 'string' ? input.serial.trim().toUpperCase() : '';
  const name = typeof input?.name === 'string' ? input.name.trim().slice(0, 48) : '';
  if (!isIP(ip) || ip.includes('%')) return { error: 'invalidIp' };
  if (!/^[A-Z0-9]{4,32}$/.test(serial)) return { error: 'invalidSerial' };
  if (typeof accessCode !== 'string' || !/^[!-~]{8}$/.test(accessCode)) return { error: 'invalidCode' };
  const id = typeof input.id === 'string' && /^[\w-]{1,48}$/.test(input.id) ? input.id : 'primary';
  return { printer: { id, name, ip, serial, accessCode } };
}

export function normalizeSettings(input) {
  const printers = Array.isArray(input?.printers) ? input.printers : [];
  const byId = new Map();
  for (const candidate of printers) {
    const { printer } = normalizePrinter(candidate, candidate?.accessCode);
    if (printer) byId.set(printer.id, printer);
  }
  const raw = Number(input?.refreshMs);
  return {
    printers: [...byId.values()],
    mode: input?.mode === 'cloud' ? 'cloud' : 'lan',
    cloud: normalizeCloud(input?.cloud),
    refreshMs: Number.isInteger(raw) && raw >= 500 && raw <= 5000 ? raw : defaults.refreshMs
  };
}

function normalizeCloud(input) {
  const region = cloudRegion(input?.region);
  const key = typeof input?.key === 'string' && /^[a-f0-9-]{36}$/.test(input.key) ? input.key : null;
  const selected = input?.printer;
  const printer = key && isSerial(selected?.serial) ? {
    serial: selected.serial,
    name: typeof selected.name === 'string' ? selected.name.slice(0, 64) : selected.serial,
    model: typeof selected.model === 'string' ? selected.model.slice(0, 48) : ''
  } : null;
  return { region, key, printer };
}

export class ConfigStore {
  constructor(dir = process.env.BAMBUDECK_CONFIG_DIR || join(process.platform === 'win32'
    ? (process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'))
    : join(homedir(), 'Library', 'Application Support'), 'BambuDeck')) {
    this.dir = dir;
    this.file = join(dir, 'settings.json');
    this.settings = normalizeSettings();
    try {
      this.settings = normalizeSettings(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      this.loadError = error.code !== 'ENOENT';
    }
  }

  save(next) {
    const temp = join(this.dir, `settings-${randomUUID()}.tmp`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(this.dir, 0o700);
    try {
      writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      renameSync(temp, this.file);
    } finally {
      rmSync(temp, { force: true });
    }
    this.settings = next;
    this.loadError = false;
  }

  view() {
    const { printers, refreshMs, mode } = this.settings;
    const printer = printers[0];
    return {
      refreshMs, mode, loadError: Boolean(this.loadError),
      printer: printer ? { name: printer.name, ip: printer.ip, serial: printer.serial, hasCode: true } : null
    };
  }
}

export function inspectorKey() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const unwrap = (ciphertext) => privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, ciphertext);
  return {
    publicKey: publicKey.export({ format: 'jwk' }),
    decrypt(ciphertext) {
      if (typeof ciphertext !== 'string' || !/^[A-Za-z0-9+/]{342}==$/.test(ciphertext)) return null;
      try {
        return unwrap(Buffer.from(ciphertext, 'base64')).toString('utf8');
      } catch {
        return null;
      }
    },
    openEnvelope(envelope) {
      const { wrappedKey, iv, data } = envelope ?? {};
      if (!/^[A-Za-z0-9+/]{342}==$/.test(wrappedKey)
        || !/^[A-Za-z0-9+/]{16}$/.test(iv)
        || typeof data !== 'string' || data.length > 6400 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
      let key;
      try {
        key = unwrap(Buffer.from(wrappedKey, 'base64'));
        const bytes = Buffer.from(data, 'base64');
        const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
        cipher.setAuthTag(bytes.subarray(-16));
        const clear = Buffer.concat([cipher.update(bytes.subarray(0, -16)), cipher.final()]);
        try {
          return JSON.parse(clear.toString('utf8'));
        } finally {
          clear.fill(0);
        }
      } catch {
        return null;
      } finally {
        key?.fill(0);
      }
    }
  };
}
