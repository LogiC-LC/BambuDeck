import { Host } from './host.js';
import { Controller } from './controller.js';
import { ConfigStore } from './config.js';
import { diagnostics } from './diagnostics.js';

const [address = '127.0.0.1', port = '3906', language] = process.argv.slice(2);
const host = new Host(address, port);
const store = new ConfigStore();
const diagnostic = diagnostics(store.dir);
const controller = new Controller(host, { store, diagnostic, language });
diagnostic('plugin.started');
if (store.loadError) diagnostic('settings.readFailed');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  host.close();
  await controller.stop();
  diagnostic('plugin.stopped');
}

host.once('disconnect', stop);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
