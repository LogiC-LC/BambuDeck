// Simulated Studio and isolated process boundaries. No user profile is opened.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { until } from './helpers.mjs';

const cwd = fileURLToPath(new URL('../com.ulanzi.bambudeck.ulanziPlugin/', import.meta.url));
const { WebSocketServer } = createRequire(join(cwd,'package.json'))('ws');
const host = new WebSocketServer({ host:'127.0.0.1', port:0 });
await once(host, 'listening');
const dir = mkdtempSync(join(tmpdir(),'bd-stop-'));
const read = () => readFileSync(join(dir,'diagnostics.log'),'utf8');
const children = [];
try {
  for (const kind of ['uncaughtException','unhandledRejection','signal','closed']) {
    const failure = kind === 'uncaughtException' ? 'throw Error("TEST_PRIVATE")'
      : kind === 'unhandledRejection' ? 'void Promise.reject(Error("TEST_PRIVATE"))' : '';
    const source = 'await import("./plugin/app.js");setTimeout(() => { ' + failure + ' }, 350)';
    const connection = once(host, 'connection', { signal: AbortSignal.timeout(5000) });
    const child = spawn(process.execPath, ['--input-type=module', '-e', source, 'app', '127.0.0.1',
      String(host.address().port), 'en-GB'], { cwd, stdio:'ignore', env:{...process.env,BAMBUDECK_CONFIG_DIR:dir} });
    children.push(child);
    const exit = once(child, 'exit', { signal: AbortSignal.timeout(7000) });
    const [socket] = await connection;
    await until(() => read().split(' host.connected ').length === children.length + 1);
    if (kind === 'signal') child.kill('SIGTERM');
    if (kind === 'closed') socket.close();
    assert.equal((await exit)[0], failure ? 1 : 0);
    const log = read().split(' plugin.started ').at(-1);
    if (failure) assert.ok(log.includes(' plugin.' + kind + ' '));
    assert.ok(log.includes(' plugin.stopped '));
    assert.ok(!read().includes('TEST_PRIVATE'));
    console.log(kind, 'exit and redaction passed');
  }
  const sessions = read().split(' plugin.started ').slice(1).map(s => JSON.parse(s.split('\n')[0]).sessionId);
  assert.equal(new Set(sessions).size, 4);
  console.log('4 distinct startup sessions, each stopped before next launch.');
} finally {
  for (const child of children) if (child.exitCode == null) child.kill();
  for (const client of host.clients) client.terminate();
  host.close();
  rmSync(dir, { recursive:true, force:true });
}
