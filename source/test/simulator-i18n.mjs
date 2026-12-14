import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { broker } from './broker.mjs';
import { until } from './helpers.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const output = dirname(source.slice(0, -1));
const workspace = dirname(output);
const toolchain = join(workspace, '.toolchain');
const sdk = resolve(process.env.BAMBU_SIMULATOR_DIR ?? join(toolchain, 'simulator'));
const playwright = resolve(process.env.BAMBUDECK_PLAYWRIGHT_ENTRY ?? join(toolchain, 'visual-test/node_modules/playwright/index.mjs'));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(toolchain, 'browsers');
const { chromium } = await import(pathToFileURL(playwright).href);
const work = mkdtempSync(join(tmpdir(), 'bambu-sim-i18n-'));
const root = join(work, 'UlanziDeckSimulator');
const config = join(work, 'config');
const plugin = 'com.ulanzi.bambudeck.ulanziPlugin';
const childProcesses = [];
let browser;
let mqtt;

function launch(script, cwd, args = [], env = {}) {
  const log = openSync(join(work, `child-${childProcesses.length}.log`), 'w');
  const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', log, log] });
  closeSync(log);
  childProcesses.push(child);
  return child;
}

async function drop(dashboard, name, action, slot) {
  const key = dashboard.locator('.ulanzi-key').nth(slot);
  await dashboard.locator(`.draggable[data-action="${name}___${action}"]`).waitFor();
  await key.evaluate((node, value) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', value);
    node.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, `${name}___${action}`);
  const id = await key.getAttribute('data-key');
  return dashboard.evaluate((id) => {
    const row = activeKeys[id];
    return { uuid: row.uuid, key: row.key, actionid: row.actionid };
  }, id);
}

async function waitSvg(dashboard, context, pattern) {
  await dashboard.waitForFunction(({ key, pattern }) => {
    const img = document.querySelector(`.ulanzi-key[data-key="${key}"] img`);
    if (!img?.complete || !img.naturalWidth || !img.src.startsWith('data:image/svg+xml')) return false;
    const svg = new TextDecoder().decode(Uint8Array.from(atob(img.src.split(',')[1]), (x) => x.charCodeAt(0)));
    return svg.includes(pattern);
  }, { key: context.key, pattern });
}

try {
  mkdirSync(join(root, 'plugins'), { recursive: true });
  for (const entry of ['app.js', 'package.json', 'static', 'server']) cpSync(join(sdk, entry), join(root, entry), { recursive: true });
  symlinkSync(join(sdk, 'node_modules'), join(root, 'node_modules'), 'junction');
  symlinkSync(join(source, plugin), join(root, 'plugins', plugin), 'junction');
  mkdirSync(config);
  mqtt = await broker({ port: 8883, serials: ['SIMULATOR001', 'SIMULATOR002'] });
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    refreshMs: 500, mode: 'lan', printers: ['SIMULATOR001', 'SIMULATOR002'].map((serial, i) => ({
      id: i ? 'secondary' : 'primary', name: i ? 'H2C-4AMS' : 'X1C-1AMS', serial, ip: '127.0.0.1', accessCode: mqtt.accessCode
    }))
  }));
  launch(join(root, 'app.js'), root);
  await until(() => readFileSync(join(work, 'child-0.log'), 'utf8').includes('server started'));
  launch('plugin/app.js', join(source, plugin), ['127.0.0.1', '39069', 'zh_CN'], { BAMBUDECK_CONFIG_DIR: config });

  browser = await chromium.launch({ headless: true });
  const dashboard = await browser.newPage({ viewport: { width: 1680, height: 1180 } });
  const errors = [];
  dashboard.on('pageerror', (e) => errors.push(e.message));
  await dashboard.goto('http://127.0.0.1:39069');
  await dashboard.locator('.slider-item-overlay[data-uuid="com.ulanzi.ulanzistudio.bambudeck"]').waitFor({ state: 'hidden' });

  const { default: locale } = await import('../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js');
  dashboard.setDefaultTimeout(9000);
  // Expand only the simulator scroll areas to capture all 21 items, without editing plugin styles.
  await dashboard.addStyleTag({ content: '.ulanzi-window {height:1110px;width:1050px} .ulanzi-slider {width:410px} .action-iframe {height:620px}' });
  const progress = await drop(dashboard, plugin, 0, 0);
  for (const [i, index] of [1, 2, 3, 4, 8, 12, 14, 20].entries()) await drop(dashboard, plugin, index, i + 1);
  await until(() => mqtt.metrics.accepted > 0);
  await waitSvg(dashboard, progress, '68%');
  mqtt.emit({ print: { ams: { ams: [{ id: '0', home_flag: '128', tray: [
    { id: '0', state: 9, tray_type: 'PLA', tray_color: '56ADDAFF', remain: 45 },
    { id: '1', state: 9, tray_type: 'PETG', tray_color: 'F0BC45FF', remain: 72 },
    { id: '2', state: 0, tray_type: '' }, { id: '3', state: 0, tray_type: '' }
  ] }] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } } });
  await dashboard.locator('input[name=loadAction][value=yes]').check();
  const panel = dashboard.frameLocator('.action-iframe iframe');
  const menu = dashboard.locator('#ulanzi-list');
  for (const code of ['zh_CN', 'en', 'ja_JP', 'de_DE', 'ko_KR', 'pt_PT', 'es_ES', 'zh_HK', 'en']) {
    const data = locale.data[code];
    await dashboard.locator('input[name=language][value=' + code + ']').check();
    await menu.getByText(data.catalogue[0], { exact: true }).waitFor();
    assert.deepEqual(await menu.locator('.action-icon span').allTextContents(), data.catalogue);
    assert.deepEqual(await menu.locator('li').evaluateAll(items => items.map(it => it.title)), data.tooltips);
    assert.equal(await menu.locator('.slider-item-title').getAttribute('title'), data.description);
    await panel.locator('html[lang="' + data.tag + '"] #mode:enabled').waitFor();
    await waitSvg(dashboard, progress, 'xml:lang="' + data.tag + '"');
    await panel.locator('#mode').selectOption('cloud');
    await panel.locator('#cloud-method').selectOption('token');
    assert.equal(await panel.locator('#token-guide').innerText(), data.inspector.tokenGuide);
    assert.equal(await panel.locator('#token-guide').getAttribute('href'), './help/' + locale.guideFile(code, 'international'));
    await panel.locator('#cloud-method').blur();
    await dashboard.locator('.ulanzi-window').screenshot({ path: join(output, 'previews-R2.0-beta.5', 'simulator-' + code + '.png') });
    console.log(code, '21 names + tooltips, Description, existing key SVG, inspector and guide OK');
  }
  const added = await drop(dashboard, plugin, 5, 8);
  await waitSvg(dashboard, added, 'xml:lang="en"');
  // Compare both archives through the simulator's own list renderer with raw, unmatched host codes.
  if (process.env.BAMBU_COMPARE_BETA3 === '1') {
    const { unzipSync } = createRequire(join(source, plugin, 'package.json'))('fflate');
    const local = await browser.newPage();
    for (const version of ['beta.3', 'beta.4']) {
      const zip = unzipSync(readFileSync(join(output, 'BambuDeck-R2.0-' + version + '-Windows-macOS.zip')));
      const json = file => JSON.parse(Buffer.from(zip[plugin + '/' + file]));
      const manifest = json('manifest.json');
      for (const code of locale.codes) {
        if (zip[plugin + '/' + code + '.json']) manifest[code + '_DATA'] = json(code + '.json');
      }
      for (const raw of ['en', 'en-US', 'en-GB', 'fr-FR']) {
        await dashboard.evaluate(({ raw, plugin, manifest }) => {
          config.language = raw;
          return listUpdated({ [plugin]: manifest });
        }, { raw, plugin, manifest });
        const expected = raw === 'en' ? manifest.en_DATA : manifest;
        assert.deepEqual(await menu.locator('.action-icon span').allTextContents(), expected.Actions.map(a => a.Name));
        assert.equal(await menu.locator('.slider-item-title').getAttribute('title'), expected.Description);
        const chinese = version === 'beta.3' && raw !== 'en';
        assert.equal(expected.Actions[0].Name, chinese ? '打印进度' : 'Print Progress');
        console.log(version, raw, expected.Actions[0].Name, expected.Description);
      }
      const dir = join(work, version);
      for (const [path, bytes] of Object.entries(zip)) {
        if (!path.startsWith(plugin + '/property-inspector/help/') && !path.startsWith(plugin + '/assets/i18n/')) continue;
        if (path.endsWith('/') || path.includes('..')) continue;
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), bytes);
      }
      for (const query of ['', '?language=en&region=international']) {
        const file = version === 'beta.3' ? 'token.html' : locale.guideFile('en', 'international');
        await local.goto(pathToFileURL(join(dir, plugin, 'property-inspector/help', file)).href + query);
        const title = await local.locator('h1').innerText();
        const domain = await local.locator('#site-example').innerText();
        assert.equal(title, version === 'beta.3' && !query ? locale.data.zh_CN.guide.title : locale.data.en.guide.title);
        console.log(version, query || '(no query)', title, domain);
      }
    }
    await local.close();
  }
  assert.deepEqual(errors, []);
  console.log('New English key OK. Page errors: 0.');
} finally {
  if (browser) await browser.close();
  for (const child of childProcesses) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  await mqtt?.stop();
  rmSync(work, { recursive: true, force: true });
}
