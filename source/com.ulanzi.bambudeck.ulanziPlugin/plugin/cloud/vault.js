import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CloudError, isRegion, isToken } from './api.js';

const service = 'BambuDeck.Cloud';
const account = 'BambuDeck';
const windowsBridge = new URL('./credential-manager.ps1', import.meta.url);

function run(command, args, input, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill(), 30000);
    const replies = { out: '', err: '' };
    for (const [stream, key] of [[child.stdout, 'out'], [child.stderr, 'err']]) {
      stream.setEncoding('utf8');
      stream.on('data', (text) => {
        replies[key] += text;
        if (replies[key].length > 16384) child.kill();
      });
    }
    child.stdin.on('error', () => {});
    child.once('error', () => reject(new CloudError('cloudVault')));
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ ...replies, code });
    });
    child.stdin.end(input);
  });
}

function decode(encoded) {
  try {
    const entry = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (isToken(entry.token) && isRegion(entry.region) && /^u_[A-Za-z0-9_-]{1,120}$/.test(entry.username)
      && /^[a-f0-9-]{36}$/.test(entry.id) && (entry.expires === null || Number.isSafeInteger(entry.expires))) {
      const { id, region, username, token, expires } = entry;
      return { id, region, username, token, expires };
    }
  } catch {
    // Malformed entries are never returned to callers.
  }
  throw new CloudError('cloudVault');
}

export function credentialVault({ platform = process.platform, execute = run } = {}) {
  const fail = () => { throw new CloudError('cloudVault'); };
  if (platform === 'win32') {
    const windows = process.env.SystemRoot || process.env.WINDIR;
    const powerShell = windows ? join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
    const bridge = readFileSync(windowsBridge, 'utf8');
    const perform = (op, input, signal) => {
      // Inline the fixed script to keep the user's PowerShell policy intact.
      const script = `& {\n${bridge}\n} -Operation '${op}'`;
      return execute(powerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], input, signal);
    };
    return {
      async read(signal) {
        const reply = await perform('get', undefined, signal);
        if (reply.code === 3) return null;
        return reply.code === 0 ? decode(reply.out.trim()) : fail();
      },
      async save(entry) {
        const bytes = JSON.stringify(entry);
        if (Buffer.byteLength(bytes) > 2560) fail();
        const reply = await perform('put', Buffer.from(bytes).toString('base64') + '\n');
        if (reply.code !== 0) fail();
      },
      async clear() {
        if ((await perform('remove')).code !== 0) fail();
      }
    };
  }

  if (platform === 'darwin') {
    const selectors = ['-s', service, '-a', account];
    const missing = (reply) => reply.code === 44
      || (reply.code === 1 && /specified item could not be found in the keychain/i.test(reply.err));
    const read = async (signal) => {
      const reply = await execute('security', ['find-generic-password', ...selectors, '-w'], undefined, signal);
      if (missing(reply)) return null;
      return reply.code === 0 ? decode(reply.out.trim()) : fail();
    };
    return {
      read,
      async save(entry) {
        const encoded = Buffer.from(JSON.stringify(entry)).toString('base64');
        const reply = await execute('security', ['-i'],
          `add-generic-password -U -s ${service} -a ${account} -w ${encoded}\n`);
        if (reply.code !== 0 || (await read())?.id !== entry.id) fail();
      },
      async clear() {
        const reply = await execute('security', ['delete-generic-password', ...selectors]);
        if (reply.code !== 0 && !missing(reply)) fail();
      }
    };
  }

  return { read: fail, save: fail, clear: fail };
}
