import { chmodSync, mkdirSync, linkSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDecipheriv, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import { cloudRegion, isSerial } from './cloud/api.js';

export const defaults = Object.freeze({ printers: [], refreshMs: 1000 });
const schemaVersion = 2;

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
    if (printer) byId.set(printer.id, { ...printer, enabled: candidate.enabled !== false });
  }
  const raw = Number(input?.refreshMs);
  return {
    schemaVersion,
    printers: [...byId.values()],
    lanActiveId: byId.get(input?.lanActiveId)?.enabled ? input.lanActiveId
      : [...byId.values()].find(({ enabled }) => enabled)?.id ?? null,
    mode: input?.mode === 'cloud' ? 'cloud' : 'lan',
    cloud: normalizeCloud(input?.cloud),
    refreshMs: Number.isInteger(raw) && raw >= 500 && raw <= 5000 ? raw : defaults.refreshMs
  };
}

function normalizeCloud(input) {
  const region = cloudRegion(input?.region);
  const key = typeof input?.key === 'string' && /^[a-f0-9-]{36}$/.test(input.key) ? input.key : null;
  const entries = new Map();
  if (key) {
    for (const entry of Array.isArray(input?.printers) ? input.printers : [input?.printer]) {
      if (!isSerial(entry?.serial)) continue;
      entries.set(entry.serial, {
        serial: entry.serial,
        name: typeof entry.name === 'string' && entry.name ? entry.name.slice(0, 64) : entry.serial,
        model: typeof entry.model === 'string' ? entry.model.slice(0, 48) : ''
      });
    }
  }
  const printers = [...entries.values()];
  const monitored = [...new Set(Array.isArray(input?.monitored) ? input.monitored : [input?.printer?.serial])]
    .filter((serial) => entries.has(serial));
  const activeSerial = monitored.includes(input?.activeSerial) ? input.activeSerial : monitored[0] ?? null;
  return { region, key, printers, monitored, activeSerial, printer: entries.get(activeSerial) ?? null };
}

export function configDirectory() {
  return process.env.BAMBUDECK_CONFIG_DIR || join(process.platform === 'win32'
    ? (process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'))
    : join(homedir(), 'Library', 'Application Support'), 'BambuDeck');
}

export class ConfigStore {
  constructor(dir = configDirectory()) {
    this.dir = dir;
    this.file = join(dir, 'settings.json');
    this.settings = normalizeSettings();
    try {
      const bytes = readFileSync(this.file);
      this.hasFile = true;
      const original = JSON.parse(bytes);
      if (original === null || typeof original !== 'object' || Array.isArray(original)
          || (original.schemaVersion !== undefined && original.schemaVersion !== schemaVersion)) {
        throw new Error('Unsupported settings schema');
      }
      this.settings = normalizeSettings(original);
      if (original.schemaVersion !== schemaVersion && (original.printers || original.cloud || original.mode)) {
        const backup = join(dir, 'settings.r1.2.1.backup.json');
        const staged = join(dir, `backup-${randomUUID()}.tmp`);
        try {
          writeFileSync(staged, bytes, { mode: 0o600, flag: 'wx' });
          try {
            linkSync(staged, backup);
          } catch (error) {
            if (error.code !== 'EEXIST' || !lstatSync(backup).isFile()) throw error;
            if (!readFileSync(backup).equals(bytes)) {
              linkSync(staged, join(dir, `settings.r1.2.1.backup-${Date.now()}-${randomUUID()}.json`));
            }
          }
          this.save(this.settings);
        } catch {
          this.readOnly = true;
          this.loadError = true;
        } finally {
          try { rmSync(staged, { force: true }); } catch {
            // Leave a private temporary file if the directory became unavailable.
          }
        }
      }
    } catch (error) {
      this.loadError = error.code !== 'ENOENT';
      this.readOnly = this.loadError;
    }
  }

  save(next) {
    if (this.readOnly) throw new Error('Settings are read-only');
    next = normalizeSettings(next);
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
    const { lanActiveId } = this.settings;
    const devices = printers.map(({ id, name, ip, serial, enabled }) => ({ id, name, ip, serial, enabled, hasCode: true }));
    return {
      refreshMs, mode, loadError: Boolean(this.loadError), lanActiveId, printers: devices,
      printer: devices.find(({ id }) => id === lanActiveId) ?? devices[0] ?? null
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
