import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import locale from '../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js';

const entry = process.env.BAMBUDECK_PLAYWRIGHT_ENTRY;
const { chromium } = await import(pathToFileURL(entry).href);
const url = new URL('../com.ulanzi.bambudeck.ulanziPlugin/property-inspector/inspector.html', import.meta.url);
url.search = new URLSearchParams({ uuid: 'com.ulanzi.ulanzistudio.bambudeck.progress', actionid: 'test', key: '0_0', language: 'zh_CN' });
const copy = locale.data.zh_CN.inspector;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 480, height: 660 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  await page.addInitScript(() => {
    window.sockets = [];
    window.outgoing = [];
    window.WebSocket = class {
      static OPEN = 1;
      constructor() { this.readyState = 0; sockets.push(this); }
      open() { this.readyState = 1; this.onopen(); }
      close() { this.readyState = 3; this.onclose?.({}); }
      send(data) { outgoing.push(JSON.parse(data)); }
    };
    window.loads = () => outgoing.filter(m => m.payload?.type === 'load');
    window.deliver = (fields = {}) => {
      const last = loads().at(-1);
      const payload = { type: 'settings', mode: 'lan', refreshMs: 1000, printers: [], action: 'progress',
        loadId: last.payload.loadId, ...fields };
      sockets.at(-1).onmessage({ data: JSON.stringify({ ...last, cmd: 'sendToPropertyInspector', payload }) });
    };
  });
  const result = page.locator('#result');
  const retry = page.locator('#retry-init');
  const shot = name => page.screenshot({ fullPage: true, path: fileURLToPath(new URL('../../previews-R2.0-beta.5/startup-' + name + '.png', import.meta.url)) });
  await page.goto(url.href);
  await page.clock.runFor(15000);
  assert.equal(await page.evaluate(() => sockets.length), 3);
  assert.equal(await result.textContent(), copy.disconnected);
  assert.ok(await retry.isVisible());
  await shot('host');
  await page.evaluate(() => { document.querySelector('#retry-init').click(); sockets.at(-1).open(); });
  await page.clock.runFor(9000);
  assert.equal(await result.textContent(), copy.settingsTimeout);
  assert.equal(await page.evaluate(() => loads().length), 3);
  assert.ok(await retry.isVisible());
  await shot('settings');
  await page.evaluate(() => deliver({ printerLink: 'offline' }));
  assert.ok(await retry.isHidden());
  assert.ok(await page.locator('#printer-link').isVisible());
  assert.equal(await result.textContent(), '');
  await shot('offline');
  await page.evaluate(() => {
    document.querySelector('#name').value = 'user edit';
    deliver();
  });
  assert.equal(await page.locator('#name').inputValue(), 'user edit');
  await page.evaluate(() => sockets.at(-1).close());
  await page.clock.runFor(600);
  await page.evaluate(() => { sockets.at(-1).open(); deliver({ loadError: true }); });
  assert.equal(await result.textContent(), copy.loadFailed);
  assert.ok(await page.locator('#save').isDisabled());
  await shot('config');
  await page.evaluate(() => { document.querySelector('#retry-init').click(); deliver({ mode: 'cloud', cloud: { status: 'cloudLoading' } }); });
  assert.equal(await page.locator('#cloud-status').textContent(), copy.cloudLoading);
  await page.evaluate(() => deliver({ type: 'devices', cloud: { status: 'cloudSignedIn', printers: [] } }));
  assert.ok(await page.locator('#cloud-device-fields').isVisible());
  await page.clock.runFor(31000);
  assert.ok(await retry.isHidden());
  await page.evaluate(() => sockets.at(-1).close());
  await page.clock.runFor(600);
  await page.evaluate(() => { sockets.at(-1).open(); deliver({ mode: 'cloud', cloud: { status: 'cloudLoading' } }); });
  await page.clock.runFor(31000);
  assert.equal(await result.textContent(), copy.settingsTimeout);
  assert.ok(await retry.isVisible());
  assert.deepEqual(errors, []);
  console.log('Chromium PI with real SDK and mock WebSocket passed: 3 silent sockets, 3 lost loads, late reply, duplicate, offline printer, close/reconnect, file error, retry, cloud ready and missing status.');
} finally {
  await browser.close();
}
