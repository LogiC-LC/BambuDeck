import assert from 'node:assert/strict';
import { openSync, closeSync, mkdirSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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

const work = mkdtempSync(join(tmpdir(), 'bambu-sim-stale-'));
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

async function waitSvg(dashboard, context, predicate, timeout = 75000) {
  await dashboard.waitForFunction(({ key, sourceFn }) => {
    const image = document.querySelector(`.ulanzi-key[data-key="${key}"] img`);
    if (!image?.complete || !image.naturalWidth || !image.src.startsWith('data:')) return false;
    const svg = new TextDecoder().decode(Uint8Array.from(atob(image.src.split(',')[1]), (x) => x.charCodeAt(0)));
    return (new Function('svg', `return (${sourceFn})(svg)`))(svg);
  }, { key: context.key, sourceFn: predicate.toString() }, { timeout });
}

try {
  mkdirSync(join(root, 'plugins'), { recursive: true });
  for (const entry of ['app.js', 'package.json', 'static', 'server']) cpSync(join(sdk, entry), join(root, entry), { recursive: true });
  symlinkSync(join(sdk, 'node_modules'), join(root, 'node_modules'), 'junction');
  symlinkSync(join(source, plugin), join(root, 'plugins', plugin), 'junction');
  mkdirSync(config);

  mqtt = await broker({ port: 8883, serials: ['SIMSTALE01'] });
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    refreshMs: 500, mode: 'lan', printers: [{
      id: 'primary', name: 'IDLE-SIM', serial: 'SIMSTALE01', ip: '127.0.0.1', accessCode: mqtt.accessCode
    }]
  }));

  launch(join(root, 'app.js'), root);
  await until(() => readFileSync(join(work, 'child-0.log'), 'utf8').includes('server started'));
  launch('plugin/app.js', join(source, plugin), ['127.0.0.1', '39069', 'zh_CN'], { BAMBUDECK_CONFIG_DIR: config });

  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const dashboard = await ctx.newPage();
  const backgroundTab = await ctx.newPage();
  await dashboard.goto('http://127.0.0.1:39069');
  await dashboard.locator('.slider-item-overlay[data-uuid="com.ulanzi.ulanzistudio.bambudeck"]').waitFor({ state: 'hidden' });

  const statusKey = await drop(dashboard, plugin, 8, 0); // status
  const onlineKey = await drop(dashboard, plugin, 9, 1); // online
  await until(() => mqtt.metrics.accepted === 1, 8000);

  const idlePayload = { print: { command: 'push_status', gcode_state: 'IDLE', mc_percent: 0, nozzle_temper: 26, bed_temper: 24 } };
  mqtt.emit(idlePayload, 'SIMSTALE01');
  await waitSvg(dashboard, statusKey, (svg) => svg.includes('空闲') && !svg.includes('数据陈旧'), 8000);
  await waitSvg(dashboard, onlineKey, (svg) => svg.includes('在线') && !svg.includes('数据陈旧'), 8000);
  console.log('Step 1 passed: Simulator connected and displaying live IDLE status.');

  // Put dashboard tab in background while suppressing printer pushall replies (broker PINGRESP remains alive).
  await backgroundTab.goto('about:blank');
  await backgroundTab.bringToFront();
  mqtt.dropPushall(true);

  // Wait for real 60s stale threshold -> dashboard updates even while backgrounded!
  await waitSvg(dashboard, statusKey, (svg) => svg.includes('数据陈旧'), 70000);
  await waitSvg(dashboard, onlineKey, (svg) => svg.includes('数据陈旧'), 10000);
  assert.ok(mqtt.metrics.pings >= 4, `Expected live broker PINGRESP during silence, got ${mqtt.metrics.pings}`);
  console.log(`Step 2 passed: Stale detected after 60s silence in background tab (broker PINGRESP count=${mqtt.metrics.pings}).`);

  // Send IDENTICAL idle payload (no value change) -> must auto-recover and redraw removing "数据陈旧"!
  mqtt.dropPushall(false);
  mqtt.emit(idlePayload, 'SIMSTALE01');
  await waitSvg(dashboard, statusKey, (svg) => svg.includes('空闲') && !svg.includes('数据陈旧'), 10000);
  await waitSvg(dashboard, onlineKey, (svg) => svg.includes('在线') && !svg.includes('数据陈旧'), 10000);
  console.log('Step 3 passed: Identical idle status recovered stale -> live and forced UI redraw.');

  // Reload dashboard page to trigger simulator setactive(active: true) reload flow -> icons must repaint!
  await dashboard.bringToFront();
  await dashboard.reload();
  await waitSvg(dashboard, statusKey, (svg) => svg.includes('空闲') && !svg.includes('数据陈旧'), 8000);
  await waitSvg(dashboard, onlineKey, (svg) => svg.includes('在线') && !svg.includes('数据陈旧'), 8000);
  console.log('Step 4 passed: Simulator page reload setactive repainted icons cleanly.');

  // Verify real diagnostics.log written by plugin/app.js.
  const log = readFileSync(join(config, 'diagnostics.log'), 'utf8');
  assert.equal(log.includes(mqtt.accessCode), false, 'Access code must not appear in diagnostics.log');
  assert.equal(log.includes('SIMSTALE01'), false, 'Serial must not appear in diagnostics.log');
  assert.match(log, /host\.connected/);
  assert.match(log, /telemetry\.live/);
  assert.match(log, /telemetry\.stale/);
  assert.match(log, /telemetry\.recovered/);
  assert.match(log, /telemetry\.health/);
  console.log('Step 5 passed: Real diagnostics.log contains all required lifecycle/health records with zero secret leakage.');
} finally {
  await browser?.close();
  for (const child of childProcesses) {
    if (child.exitCode === null && child.signalCode === null) {
      const ended = once(child, 'exit');
      child.kill();
      await ended;
    }
  }
  await mqtt?.stop();
  rmSync(work, { recursive: true, force: true });
}
