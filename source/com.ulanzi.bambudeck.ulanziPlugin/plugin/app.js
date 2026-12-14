import { Host } from './host.js';
import { Controller } from './controller.js';
import { ConfigStore, configDirectory } from './config.js';
import { diagnostics } from './diagnostics.js';
import locale from '../assets/i18n/locales.js';

const [address = '127.0.0.1', port = '3906', language] = process.argv.slice(2);
const dir = configDirectory();
const diagnostic = diagnostics(dir);
let host, controller, stopping = false;
async function stop(result, code = 0) {
  if (stopping) return;
  stopping = true;
  diagnostic('plugin.stopping', { result });
  const watchdog = setTimeout(() => {
    diagnostic('init.timeout', { stage: 'shutdown' });
    process.exit(1);
  }, 5000);
  try {
    host?.close();
    await controller?.stop();
  } catch {
    code = 1;
    diagnostic('init.failed', { stage: 'shutdown' });
  }
  clearTimeout(watchdog);
  diagnostic('plugin.stopped', { result });
  process.exit(code);
}
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, () => {
    diagnostic('plugin.' + event);
    void stop('exception', 1);
  });
}
process.once('SIGINT', () => void stop('signal'));
process.once('SIGTERM', () => void stop('signal'));

diagnostic('plugin.started', { rawLanguage: language, language: locale.normalize(language) });
diagnostic('settings.load.begin', { stage: 'config' });
const store = new ConfigStore(dir);
diagnostic(store.loadError ? 'settings.readFailed' : 'settings.load.complete', {
  stage: 'config', result: store.loadError ? 'failed' : store.hasFile ? 'loaded' : 'new',
  mode: store.settings.mode, printers: store.settings.printers.length + store.settings.cloud.printers.length
});
host = new Host(address, port, diagnostic);
controller = new Controller(host, { store, diagnostic, language });
// Studio owns the main process. Do not let a retired process reconnect to a new Studio session.
host.once('disconnect', () => void stop('closed'));
