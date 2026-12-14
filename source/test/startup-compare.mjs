// Offline reproduction against the actual archives. Never reads the user's settings or credential store.
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const folder = 'com.ulanzi.bambudeck.ulanziPlugin';
const require = createRequire(new URL('../' + folder + '/package.json', import.meta.url));
const { unzipSync } = require('fflate');
let baseline;
for (const v of [3, 4, 5]) {
  const files = unzipSync(readFileSync(new URL('../../BambuDeck-R2.0-beta.' + v + '-Windows-macOS.zip', import.meta.url)));
  const temp = mkdtempSync(join(tmpdir(), 'bd-version-'));
  try {
    const root = join(temp, folder);
    for (const [name, data] of Object.entries(files)) {
      assert.ok(name.startsWith(folder + '/') && !name.includes('..') && !/[\\:]/.test(name));
      if (name.endsWith('/')) continue;
      const destination = join(temp, name);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }
    const manifest = JSON.parse(readFileSync(join(root, 'manifest.json')));
    assert.equal(manifest.Version, '2.0.0-beta.' + v);
    const invariant = [manifest.UUID, manifest.Actions.map(a => a.UUID), manifest.OS];
    baseline ??= invariant;
    assert.deepEqual(invariant, baseline);
    const { Controller } = await import(pathToFileURL(join(root, 'plugin/controller.js')));
    const { ConfigStore } = await import(pathToFileURL(join(root, 'plugin/config.js')));
    const store = new ConfigStore(join(temp, 'config'));
    store.save({ mode: 'cloud', cloud: { key: 'a'.repeat(36), region: 'international' } });
    const host = new EventEmitter();
    const events = [], replies = [];
    host.send = m => Boolean(events.push(m.cmd));
    host.setBaseDataIcon = () => true;
    host.sendToPropertyInspector = (_, p) => replies.push(p.type);
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    const controller = new Controller(host, { store, key: { publicKey: {} },
      cloud: { vault: { read: () => waiting }, api: {} } });
    const context = { uuid: manifest.Actions[0].UUID, key: '0_0', actionid: 'fixture' };
    host.emit('connect');
    host.emit('message', { ...context, cmd: 'setactive', active: true });
    host.emit('message', { ...context, cmd: 'add' });
    host.emit('message', { ...context, cmd: 'sendToPlugin', payload: { type: 'load', studioLanguage: 'ja_JP' } });
    const result = { getSettings: events.filter(cmd => cmd === 'getSettings').length,
      repliedWhileVaultPending: replies.includes('settings') };
    release(null);
    await controller.cloud.initialize();
    await controller.stop();
    assert.deepEqual(result, { getSettings: v === 5 ? 1 : 0, repliedWhileVaultPending: v === 5 });
    console.log(manifest.Version, 'setactive before add with vault pending', JSON.stringify(result));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
