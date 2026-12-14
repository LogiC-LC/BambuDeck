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
const work = mkdtempSync(join(tmpdir(), 'bambu-simulator-'));
const root = join(work, 'UlanziDeckSimulator');
const config = join(work, 'config');
const file = join(work, 'image-log.jsonl');
const plugin = 'com.ulanzi.bambudeck.ulanziPlugin';
const image = 'com.ulanzi.bambudeckimages.ulanziPlugin';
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

function inspectorUrl(name, path, context) {
  return `http://127.0.0.1:39069/${name}/${path}?` + new URLSearchParams({
    mode: 'simulate', address: '127.0.0.1', port: '39069', language: 'zh_CN', ...context
  });
}

async function icon(dashboard, context, pattern) {
  const row = dashboard.locator(`.ulanzi-key[data-key="${context.key}"] img`);
  await dashboard.waitForFunction(({ key, pattern }) => {
    const image = document.querySelector(`.ulanzi-key[data-key="${key}"] img`);
    if (!image?.complete || !image.naturalWidth || !image.src.startsWith('data:')) return false;
    const svg = new TextDecoder().decode(Uint8Array.from(atob(image.src.split(',')[1]), (x) => x.charCodeAt(0)));
    return svg.includes(pattern);
  }, { key: context.key, pattern });
  return row;
}

try {
  mkdirSync(join(root, 'plugins'), { recursive: true });
  for (const entry of ['app.js', 'package.json', 'static', 'server']) cpSync(join(sdk, entry), join(root, entry), { recursive: true });
  symlinkSync(join(sdk, 'node_modules'), join(root, 'node_modules'), 'junction');
  symlinkSync(join(source, plugin), join(root, 'plugins', plugin), 'junction');
  const probe = join(output, 'image-render-test', image);
  symlinkSync(probe, join(root, 'plugins', image), 'junction');
  mkdirSync(config);
  mqtt = await broker({ port: 8883, serials: ['SIMULATOR001', 'SIMULATOR002'] });
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    refreshMs: 500, mode: 'lan', printers: ['SIMULATOR001', 'SIMULATOR002'].map((serial, i) => ({
      id: i ? 'secondary' : 'primary', name: i ? 'BETA' : 'ALPHA', serial, ip: '127.0.0.1', accessCode: mqtt.accessCode
    }))
  }));
  launch(join(root, 'app.js'), root);
  await until(() => readFileSync(join(work, 'child-0.log'), 'utf8').includes('server started'));
  launch('plugin/app.js', join(source, plugin), ['127.0.0.1', '39069', 'zh_CN'], { BAMBUDECK_CONFIG_DIR: config });
  launch('plugin/app.js', probe, ['127.0.0.1', '39069', 'zh_CN'], { BAMBUDECK_IMAGE_LOG: file });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 1050 } });
  const dashboard = await context.newPage();
  const pluginPage = await context.newPage();
  const imagePage = await context.newPage();
  const failures = [];
  for (const page of [dashboard, pluginPage, imagePage]) page.on('pageerror', (error) => failures.push(error.message));
  await dashboard.goto('http://127.0.0.1:39069');
  for (const uuid of ['bambudeck', 'bambudeckimages']) {
    await dashboard.locator(`.slider-item-overlay[data-uuid="com.ulanzi.ulanzistudio.${uuid}"]`).waitFor({ state: 'hidden' });
  }
  const progress = await drop(dashboard, plugin, 0, 0);
  const slot = await drop(dashboard, plugin, 13, 1);
  const next = await drop(dashboard, plugin, 18, 2);
  const current = await drop(dashboard, plugin, 20, 3);
  const probeKey = await drop(dashboard, image, 0, 4);
  await pluginPage.goto(inspectorUrl(plugin, 'property-inspector/inspector.html', slot));
  await pluginPage.waitForFunction(() => document.querySelector('#action-printer option[value="secondary"]'));
  await pluginPage.selectOption('#action-printer', 'secondary');
  await pluginPage.fill('#ams-unit', '128');
  await pluginPage.fill('#ams-tray', '0');
  await pluginPage.click('#action-save');
  await pluginPage.waitForFunction(() => document.querySelector('#result').textContent.includes('已保存按键设置'));
  await until(() => mqtt.metrics.accepted === 2);
  mqtt.emit({ print: { mc_percent: 24, subtask_name: 'alpha', ams: { ams: [
    { id: 0, tray: [{ id: 0, state: 9, tray_type: 'ASA', remain: 42 }] }
  ] } } }, 'SIMULATOR001');
  mqtt.emit({ print: { mc_percent: 81, subtask_name: 'beta', ams: { ams: [
    { id: 128, tray: [{ id: 0, state: 9, tray_type: 'PETG', remain: 62 }] }
  ] } } }, 'SIMULATOR002');
  await icon(dashboard, progress, '24%');
  await icon(dashboard, slot, 'PETG');
  await dashboard.evaluate((row) => send('run', row), next);
  await icon(dashboard, progress, '81%');
  await icon(dashboard, current, 'BETA');
  await icon(dashboard, slot, 'PETG');
  await pluginPage.reload();
  await pluginPage.waitForFunction(() => document.querySelector('#action-printer').value === 'secondary');
  console.log('Ulanzi Simulator: MQTT-LAN two-device status, AMS slot, global key switch, and fixed Action settings reload passed.');

  await imagePage.goto(inspectorUrl(image, 'inspector/index.html', probeKey));
  await imagePage.waitForFunction(() => document.querySelector('#metrics').textContent.includes('已连接'));
  const formats = [
    ['png', 'data:image/png;', 196], ['jpeg', 'data:image/jpeg;', 196],
    ['svg-png', 'data:image/svg+xml;', 196], ['svg-jpeg', 'data:image/svg+xml;', 196]
  ];
  const imageSelector = `.ulanzi-key[data-key="${probeKey.key}"] img`;
  const readyImage = (old, prefix, width) => dashboard.waitForFunction(({ selector, old, prefix, width }) => {
    const image = document.querySelector(selector);
    return image.src !== old && image.src.startsWith(prefix) && image.complete && image.naturalWidth === width;
  }, { selector: imageSelector, old, prefix, width });
  for (const [format, prefix, width] of formats) {
    await imagePage.selectOption('#format', format);
    const old = await dashboard.locator(imageSelector).getAttribute('src');
    await imagePage.click('#sample');
    await readyImage(old, prefix, width);
    if (format.startsWith('svg')) {
      for (const fit of ['contain', 'crop', 'stretch']) {
        await imagePage.selectOption('#fit', fit);
        const src = await dashboard.locator(imageSelector).getAttribute('src');
        await imagePage.click('#sample');
        await readyImage(src, prefix, width);
        const svg = Buffer.from((await dashboard.locator(imageSelector).getAttribute('src')).split(',')[1], 'base64').toString();
        assert.match(svg, /width="196" height="196"/);
        assert.ok(svg.includes(format === 'svg-png' ? 'image/png' : 'image/jpeg'));
        assert.ok(svg.includes(fit.toUpperCase()));
      }
      await imagePage.uncheck('#overlay');
      const src = await dashboard.locator(imageSelector).getAttribute('src');
      await imagePage.click('#sample');
      await readyImage(src, prefix, width);
      assert.doesNotMatch(Buffer.from((await dashboard.locator(imageSelector).getAttribute('src')).split(',')[1], 'base64').toString(), /<text/);
      await imagePage.check('#overlay');
    }
    for (const size of [16, 512, 2048]) {
      await imagePage.selectOption('#size', String(size));
      const src = await dashboard.locator(imageSelector).getAttribute('src');
      await imagePage.click('#sweep');
      await readyImage(src, prefix, width);
      const result = await until(() => {
        const history = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
        return history.find((record) => record.kind === 'sweep-result' && record.format === format && record.targetKiB === size);
      }, 6500);
      assert.ok(Math.abs(result.frameBytes - size * 1024) <= 4);
      assert.equal(result.acks, 1);
      assert.equal(result.writeCallbacks, 1);
      console.log(`Simulator payload ${format} ${result.frameBytes} bytes: decoded, host ack ${result.ackP95Ms} ms`);
    }
  }
  await imagePage.selectOption('#format', 'svg-jpeg');
  await imagePage.selectOption('#seconds', '10');
  for (const fps of [0.5, 1, 2, 5]) {
    await imagePage.selectOption('#fps', String(fps));
    await imagePage.click('#start');
    const result = await until(() => {
      const history = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
      return history.find((record) => record.kind === 'fps' && record.fps === fps);
    }, 14000);
    assert.equal(result.frames, 10 * fps);
    assert.equal(result.acks, result.frames);
    assert.equal(result.drops, 0);
    console.log(`Simulator ${fps} FPS => ${result.actualFps} FPS, ${result.frames} frames, ${result.bytesPerSecond} B/s, ${result.cpuMs} CPU ms, P95 ack ${result.ackP95Ms} ms`);
  }
  assert.deepEqual(failures, []);
  mqtt.emit({ print: { mc_percent: 81 } }, 'SIMULATOR002');
  await icon(dashboard, progress, '81%');
  await dashboard.screenshot({ path: join(output, 'previews-R2.0-beta.5', 'R2.0-beta.5-Multi-Ulanzi-Simulator.png') });
  await writeFileSync(join(output, 'R2.0-beta.5-ImageProbe-Simulator.jsonl'), readFileSync(file));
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
