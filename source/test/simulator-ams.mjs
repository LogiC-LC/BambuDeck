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
const work = mkdtempSync(join(tmpdir(), 'bambu-sim-ams-'));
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
  const dashboard = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  const errors = [];
  dashboard.on('pageerror', (e) => errors.push(e.message));
  await dashboard.goto('http://127.0.0.1:39069');
  await dashboard.locator('.slider-item-overlay[data-uuid="com.ulanzi.ulanzistudio.bambudeck"]').waitFor({ state: 'hidden' });

  // Drop: Progress(0), amsOverview(12), amsCurrent(14), printerNext(18), printerCurrent(20)
  const progressKey = await drop(dashboard, plugin, 0, 0);
  const overviewKey = await drop(dashboard, plugin, 12, 1);
  const currentKey = await drop(dashboard, plugin, 14, 2);
  const nextKey = await drop(dashboard, plugin, 18, 3);
  const printerKey = await drop(dashboard, plugin, 20, 4);

  await until(() => mqtt.metrics.accepted === 2);

  // Printer 1: 1×AMS (enlarged adaptive Scheme A + Scheme B slot 02 black PLA 52%)
  mqtt.emit({
    print: {
      mc_percent: 42,
      ams: {
        ams: [{
          id: '0', home_flag: '128',
          tray: [
            { id: '0', state: 9, tray_type: 'PLA', tray_color: 'C7CACDFF', remain: 80 },
            { id: '1', state: 9, tray_type: 'PLA', tray_color: '1A1D1FFF', remain: 52 },
            { id: '2', state: 9, tray_type: 'PLA', tray_color: 'F8B724FF', remain: 65 },
            { id: '3', state: 9, tray_type: 'PLA', tray_color: 'EC5823FF', remain: 40 }
          ]
        }]
      },
      extruder: { state: 0, info: [{ id: 0, snow: 1 }] }
    }
  }, 'SIMULATOR001');

  // Printer 2: 4×AMS + AMS HT (paginated Scheme A + Scheme B)
  mqtt.emit({
    print: {
      mc_percent: 78,
      ams: {
        ams: [
          {
            id: '0', home_flag: '128',
            tray: [
              { id: '0', state: 9, tray_type: 'PLA', tray_color: 'C7CACDFF', remain: 80 },
              { id: '1', state: 9, tray_type: 'PLA', tray_color: '1A1D1FFF', remain: 52 },
              { id: '2', state: 9, tray_type: 'PLA', tray_color: 'F8B724FF', remain: 65 },
              { id: '3', state: 9, tray_type: 'PLA', tray_color: 'EC5823FF', remain: 40 }
            ]
          },
          {
            id: '1', home_flag: '128',
            tray: [
              { id: '0', state: 9, tray_type: 'PETG', tray_color: 'E67324FF', remain: 91 },
              { id: '1', state: 9, tray_type: 'PETG', tray_color: 'FFFFFFFF', remain: 0 },
              { id: '2', state: 0, tray_type: '' },
              { id: '3', state: 0, tray_type: '' }
            ]
          },
          {
            id: '2', home_flag: '128',
            tray: [
              { id: '0', state: 1, tray_type: '' },
              { id: '1', state: 9, tray_type: 'PLA', tray_color: 'E85B2AFF', remain: 70 },
              { id: '2', state: 9, tray_type: 'PLA', tray_color: 'EC8429FF', remain: 55 },
              { id: '3', state: 9, tray_type: 'PLA', tray_color: 'F9BF1BFF', remain: 35 }
            ]
          },
          {
            id: '3', home_flag: '128',
            tray: [
              { id: '0', state: 0, tray_type: '' },
              { id: '1', state: 1, tray_type: '' },
              { id: '2', state: 9, tray_type: 'PLA', tray_color: 'F2F4F6FF', remain: 60 },
              { id: '3', state: 0, tray_type: '' }
            ]
          },
          {
            id: '128', home_flag: '128',
            tray: [{ id: '0', state: 9, tray_type: 'ASA', tray_color: '3D8DF2FF', remain: 73 }]
          }
        ]
      },
      extruder: { state: 0, info: [{ id: 0, snow: (0 << 8) | 1 }] }
    }
  }, 'SIMULATOR002');

  await waitSvg(dashboard, progressKey, '42%');
  await waitSvg(dashboard, overviewKey, 'AMS A');
  await waitSvg(dashboard, currentKey, '02 · PLA');
  await waitSvg(dashboard, currentKey, '52%');

  // Switch to Printer 2 (4×AMS + HT)
  await dashboard.evaluate((row) => send('run', row), nextKey);
  await waitSvg(dashboard, progressKey, '78%');
  await waitSvg(dashboard, printerKey, 'H2C-4AMS');
  await waitSvg(dashboard, overviewKey, '>D<');

  // Mid-print filament swap on Printer 2 -> AMS B slot 2 white PETG (unknown remain '--')
  mqtt.emit({ print: { extruder: { info: [{ id: 0, snow: (1 << 8) | 1 }] } } }, 'SIMULATOR002');
  await waitSvg(dashboard, currentKey, 'AMS B');
  await waitSvg(dashboard, currentKey, '02 · PETG');
  await waitSvg(dashboard, currentKey, '>--<');

  // Capture live Ulanzi Deck Simulator screenshot
  await dashboard.screenshot({ path: join(output, 'previews-R2.0-beta.3', 'R2.0-beta.3-Ulanzi-Simulator.png') });

  // Press amsOverview key -> paginates to Page 2 showing AMS HT
  await dashboard.evaluate((row) => send('run', row), overviewKey);
  await waitSvg(dashboard, overviewKey, 'AMS HT');

  assert.deepEqual(errors, []);
  console.log('Ulanzi Simulator AMS UI verification passed: 1×AMS enlarged, 4×AMS+HT switch, mid-print swap, pagination.');
} finally {
  if (browser) await browser.close();
  for (const child of childProcesses) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  await mqtt?.stop();
  rmSync(work, { recursive: true, force: true });
}
