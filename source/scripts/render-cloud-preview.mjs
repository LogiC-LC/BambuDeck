import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import locale from '../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js';
import { actions, displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';
import { inspectorKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/config.js';

const entry = process.env.BAMBUDECK_PLAYWRIGHT_ENTRY;
if (!entry) throw new Error('Set BAMBUDECK_PLAYWRIGHT_ENTRY to the local Playwright index.mjs.');
const { chromium } = await import(pathToFileURL(entry).href);
const inspector = fileURLToPath(new URL('../com.ulanzi.bambudeck.ulanziPlugin/property-inspector/', import.meta.url));
const { version } = JSON.parse(await readFile(join(inspector, '..', 'package.json'), 'utf8'));
const release = version.replace(/^([0-9]+\.[0-9]+)\.0(?=-|$)/, '$1');
const out = fileURLToPath(new URL(`../../previews-R${release}/`, import.meta.url));
const checkOnly = process.env.BAMBUDECK_PREVIEW_CHECK_ONLY === '1';
const tokenGuidePreview = process.env.BAMBUDECK_TOKEN_GUIDE_PREVIEW;
if (!checkOnly) await access(out, constants.W_OK);

const key = inspectorKey();
const exampleEmail = 'preview@example.invalid';
const code = '314159';
const demoToken = randomBytes(30).toString('base64url');
let startupLanguage = 'zh_CN';
let model = { region: 'international', status: 'cloudSignedOut', hasAuthorization: false, printers: [], selected: '' };
const cloudResult = (result) => ({ type: 'cloudResult', result, cloud: model });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 500, height: 620 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const base = 'http://localhost:39210';
  const stubs = new Set(['sdk/constants.js', 'sdk/eventEmitter.js', 'sdk/utils.js']);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    const file = url.pathname.slice(1);
    if (stubs.has(file)) return route.fulfill({ contentType: 'text/javascript', body: '' });
    if (file === 'sdk/ulanziApi.js') return route.fulfill({ contentType: 'text/javascript', body: `
      globalThis.$UD = {
        websocket: { readyState: WebSocket.OPEN },
        openUrl(url, local, param) { globalThis.mockOpenedUrl = { url, local, param }; },
        onConnected(fn) { this.connected = fn; },
        onSendToPropertyInspector(fn) { this.receive = fn; },
        on() {},
        connect() { this.connected(); },
        async sendToPlugin(payload) {
          const reply = await window.mockPlugin(payload);
          this.receive({ payload: reply });
        }
      };
    ` });
    const shared = ['assets/i18n/copy.js', 'assets/i18n/locales.js'].includes(file);
    if (!shared && !['inspector.html', 'inspector.css', 'inspector.js'].includes(file)) return route.abort();
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css'
      : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
    body: await readFile(join(inspector, shared ? '..' : '', file)) });
  });
  await page.exposeFunction('mockPlugin', async (payload) => {
    switch (payload.type) {
      case 'devices.status': return { type: 'devices', devices: [] };
      case 'load': {
        assert.ok(payload.studioLanguage === null || locale.codes.includes(payload.studioLanguage));
        return { type: 'settings', mode: 'lan', language: payload.studioLanguage ?? startupLanguage,
          refreshMs: 1000, printer: null, cloud: model, publicKey: key.publicKey };
      }
      case 'cloud.token':
        assert.equal(payload.region, 'cn');
        assert.equal(key.openEnvelope(payload.envelope)?.token === demoToken, true);
        assert.equal(JSON.stringify(payload).includes(demoToken), false);
        return { ...cloudResult('cloudBlocked'), detail: { stage: 'validateToken', status: 403 } };
      case 'cloud.email':
        assert.equal(key.openEnvelope(payload.envelope)?.email === exampleEmail, true);
        assert.equal(JSON.stringify(payload).includes(exampleEmail), false);
        model = { ...model, region: payload.region, challenge: 'email' };
        return cloudResult('cloudEmailNeeded');
      case 'cloud.code':
        assert.equal(key.openEnvelope(payload.envelope)?.code === code, true);
        model = { ...model, challenge: null, status: 'cloudSignedIn', hasAuthorization: true, printers: [
          { serial: 'DEMO001', name: '工作室打印机', model: 'P1S' },
          { serial: 'DEMO002', name: '工作台打印机', model: 'A1 mini' }
        ] };
        return cloudResult('cloudSignedIn');
      case 'cloud.select':
        assert.equal(payload.serial, 'DEMO001');
        model = { ...model, selected: payload.serial };
        return cloudResult('cloudSelected');
      case 'test': return { type: 'result', result: 'ok' };
      default: throw new Error('Unexpected preview command');
    }
  });
  const guide = page.locator('#token-guide');
  async function openTokenInspector(language, region) {
    const query = language ? '?' + new URLSearchParams({ language }) : '';
    await page.goto(`${base}/inspector.html${query}`);
    await page.locator('#mode:enabled').selectOption('cloud');
    assert.equal(await guide.isVisible(), false);
    await page.locator('#cloud-region').selectOption(region);
    await page.locator('#cloud-method').selectOption('token');
    assert.equal(await page.locator('#cloud-method').inputValue(), 'token');
    assert.equal(await page.locator('#language').count(), 0);
  }

  await openTokenInspector(null, 'international');
  await guide.press('Enter');
  assert.deepEqual(await page.evaluate(() => globalThis.mockOpenedUrl), {
    url: './property-inspector/help/token-zh_CN-international.html', local: true, param: undefined
  });
  startupLanguage = 'ko_KR';
  await openTokenInspector(null, 'international');
  assert.equal(await guide.innerText(), locale.data.ko_KR.inspector.tokenGuide);
  await page.evaluate(() => $UD.receive({ payload: { type: 'settings', mode: 'cloud', refreshMs: 1000,
    result: 'saved', action: 'amsSlot', cloud: { status: 'cloudSignedOut', region: 'cn' } } }));
  assert.equal(await page.locator('#result').innerText(), locale.data.ko_KR.inspector.saved);
  assert.equal(await guide.innerText(), locale.data.ko_KR.inspector.tokenGuide);
  await page.setViewportSize({ width: 300, height: 620 });
  for (const [code, { tag, inspector: copy }] of Object.entries(locale.data)) {
    await openTokenInspector(code, 'cn');
    assert.equal(await page.locator('html').getAttribute('lang'), tag);
    assert.equal(await guide.innerText(), copy.tokenGuide);
    await guide.click();
    assert.deepEqual(await page.evaluate(() => globalThis.mockOpenedUrl), {
      url: './property-inspector/help/' + locale.guideFile(code, 'cn'), local: true, param: undefined
    });
    assert.equal(await guide.getAttribute('href'), './help/' + locale.guideFile(code, 'cn'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, code);
    await page.evaluate(() => $UD.receive({ payload: { type: 'devices', action: 'amsSlot', devices: [
      { name: 'Demo', id: 'a', subscription: 'denied', link: 'blocked' }
    ] } }));
    assert.equal(await page.locator('#cloud-delivery li').textContent(),
      ['Demo', copy.denied, locale.data[code].keys.blocked].join(' · '));
    assert.equal(await page.locator('#ams-unit').getAttribute('placeholder'), copy.automatic);
    assert.equal(await page.locator('#action-printer option').first().textContent(), copy.followActive);
    await page.locator('#cloud-start').click();
    assert.equal(await page.locator('#result').innerText(), copy.cloudTokenInvalid);
  }
  await page.setViewportSize({ width: 500, height: 620 });
  for (const code of [...locale.codes, 'en-US', 'en-GB', 'zh-TW', 'zh-Hant', 'fr-FR']) {
    await openTokenInspector(code, 'international');
    assert.equal(await guide.innerText(), locale.data[locale.normalize(code)].inspector.tokenGuide);
    await guide.click();
    assert.equal((await page.evaluate(() => globalThis.mockOpenedUrl)).url,
      './property-inspector/help/' + locale.guideFile(code, 'international'));
    await page.evaluate(() => document.activeElement?.blur());
    if (!checkOnly && locale.codes.includes(code)) await page.locator('form').screenshot({ path: join(out, 'inspector-' + code + '.png') });
  }
  // Reused inspector with a new Studio query, without a full page load.
  for (const language of ['zh_CN','en-US','ja_JP','en-GB','zh_HK','fr-FR']) {
    await page.evaluate(lang => history.replaceState(null, '', '?language=' + lang), language);
    await guide.click();
    assert.equal((await page.evaluate(() => globalThis.mockOpenedUrl)).url,
      './property-inspector/help/' + locale.guideFile(language, 'international'));
  }
  await openTokenInspector('zh_CN', 'cn');

  const local = await browser.newPage({ viewport: { width: 1024, height: 900 }, deviceScaleFactor: 1.25 });
  local.on('pageerror', (error) => errors.push(error.message));
  await local.route(/^https?:\/\//, (route) => route.abort());
  const helpFile = pathToFileURL(join(inspector, 'help', 'token.html')).href;
  await local.goto(helpFile + '?region=international&language=en');
  assert.equal(await local.locator('h1').innerText(), 'How to get an Access Token');
  assert.equal(await local.locator('#makerworld').getAttribute('href'), 'https://makerworld.com/');
  assert.match(await local.locator('.toolbar-example').innerText(), /Application/);
  assert.match(await local.locator('.shortcuts').innerText(), /Windows[\s\S]+Ctrl[\s\S]+macOS[\s\S]+Command/);
  await local.locator('#region').selectOption('cn');
  await local.goto(helpFile + '?region=cn&language=zh_CN');
  assert.equal(await local.locator('#makerworld').getAttribute('href'), 'https://makerworld.com.cn/');
  assert.equal(await local.locator('#site-example').innerText(), 'makerworld.com.cn');
  if (tokenGuidePreview) {
    await local.evaluate(() => document.activeElement?.blur());
    await local.screenshot({ path: tokenGuidePreview, fullPage: true });
  }
  for (const code of [...locale.codes,'en-GB','zh-TW','fr-FR', '']) {
    const { tag, guide: copy } = locale.data[locale.guideLanguage(code)];
    await local.goto(helpFile + '?' + new URLSearchParams({ region: 'international', language: code }));
    assert.equal(await local.locator('html').getAttribute('lang'), tag);
    for (const region of ['international', 'cn']) {
      const domain = region === 'cn' ? 'makerworld.com.cn' : 'makerworld.com';
      const file = pathToFileURL(join(inspector, 'help', locale.guideFile(code, region))).href;
      await local.goto(file);
      assert.equal(await local.locator('html').getAttribute('lang'), tag);
      assert.equal(await local.title(), copy.title + ' · Bambu Deck');
      assert.equal(await local.locator('#makerworld').getAttribute('href'), 'https://' + domain + '/');
      assert.equal(await local.locator('#site-example').innerText(), domain);
      assert.equal(await local.locator('#makerworld').innerText(), copy.openSite.replace('{domain}', domain));
      const pairs = await local.locator('[data-copy], [data-aria]').evaluateAll((elements) =>
        elements.map((node) => [node.dataset.copy || node.dataset.aria,
          node.dataset.copy ? node.textContent : node.getAttribute('aria-label')]));
      for (const [id, value] of pairs) assert.equal(value, copy[id]);
      if (tag === 'en') assert.doesNotMatch(await local.evaluate(() => {
        const content = document.body.cloneNode(true);
        content.querySelector('#language').remove(); // Native names belong in the switcher.
        return content.textContent;
      }), /\p{Script=Han}/u);
      if (!checkOnly && locale.codes.includes(code) && region === 'international') {
        await local.screenshot({ path: join(out, 'token-guide-' + code + '.png'), fullPage: true });
      }
      if (locale.codes.includes(code)) {
        assert.equal(await local.locator('#language option').count(), 8);
        assert.equal(await local.locator('#language').inputValue(), code);
        for (const language of locale.codes) {
          await local.locator('#language').selectOption(language);
          const translated = locale.data[language].guide;
          assert.equal(await local.title(), translated.title + ' · Bambu Deck');
          assert.equal(await local.locator('#region').inputValue(), region);
          assert.equal(await local.locator('#makerworld').getAttribute('href'), 'https://' + domain + '/');
          assert.equal(await local.locator('#makerworld').innerText(), translated.openSite.replace('{domain}', domain));
          for (const [key, value] of await local.locator('[data-copy],[data-aria]').evaluateAll(nodes =>
            nodes.map(n => [n.dataset.copy || n.dataset.aria, n.dataset.copy ? n.textContent : n.getAttribute('aria-label')]))) {
            assert.equal(value, translated[key]);
          }
        }
        await local.locator('#language').selectOption(code);
      }
      await local.setViewportSize({ width: 375, height: 725 });
      assert.equal(await local.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, code);
      await local.locator('#region').selectOption(region === 'cn' ? 'international' : 'cn');
      assert.notEqual(await local.locator('#site-example').innerText(), domain);
      assert.equal(await local.locator('html').getAttribute('lang'), tag);
      await local.setViewportSize({ width: 1024, height: 900 });
    }
    console.log(code || '(empty)', 'guide:', tag, 'both regions OK');
  }
  await local.close();

  const keys = await browser.newPage();
  const sample = {
    link: 'online', freshness: 'live', phase: 'printing', progress: 100, minutes: 85,
    eta: Date.now() + 24 * 60 * 60_000, nozzle: 220, nozzleTarget: 225, bed: 60,
    bedTarget: 60, chamber: 30, layer: 142, totalLayers: 210, fan: 80, job: '机械臂支架_测试件'
  };
  const profiles = [
    ...actions.map((id) => [id, sample]),
    ...['unconfigured', 'connecting', 'offline', 'reauth', 'rateLimited', 'blocked'].map((link) => ['reconnect', { link }]),
    ...['paused', 'finished', 'fault', 'preparing', 'unknown'].map((phase) => ['status', { ...sample, phase, freshness: 'stale' }]),
    ['online', { ...sample, freshness: 'waiting' }], ['online', { ...sample, cloud: true }]
  ];
  await keys.setContent('<!doctype html><meta charset="utf-8">' + locale.codes.flatMap((code) =>
    profiles.map(([id, state]) => renderKey(id, displayModel(id, state, code), code))).join(''));
  const clipped = await keys.locator('svg text').evaluateAll((nodes) => nodes.flatMap((node) => {
    const { x, y, width, height } = node.getBBox();
    return x < 6 || x + width > 190 || y < 4 || y + height > 194 ? [
      node.ownerSVGElement.getAttribute('xml:lang') + ' / ' + node.textContent
    ] : [];
  }));
  assert.deepEqual(clipped, []);
  if (!checkOnly) {
    await keys.setViewportSize({ width: 1160, height: 790 });
    await keys.setContent(`<!doctype html><meta charset="utf-8"><style>
      body { margin: 0; padding: 22px; background: #101512; color: #f2f6f3; font: 16px system-ui,sans-serif; }
      h1 { margin: 0 0 18px; font-size: 28px; }
      main { display: grid; grid-template-columns: repeat(4, max-content); gap: 18px; }
      h2 { margin: 0 0 8px; font-size: 17px; font-weight: 600; }
      svg { display: inline-block; width: 128px; height: 128px; margin-right: 4px; }
      </style><h1>Bambu Deck R${release}</h1><main>` + locale.codes.map((code) =>
      `<section lang="${locale.data[code].tag}"><h2>${locale.data[code].name}</h2>` +
      [ ['status', { ...sample, phase: 'finished' }], ['reconnect', { link: 'offline' }] ]
        .map(([id, state]) => renderKey(id, displayModel(id, state, code), code)).join('') + '</section>').join('') +
      '</main>');
    await keys.setViewportSize({ width: 1180, height: 395 });
    await keys.screenshot({ path: join(out, 'localized-keys.png'), fullPage: true });
  }
  await keys.close();

  await page.locator('#cloud-token').fill(demoToken);
  await page.locator('#cloud-start').click();
  await page.waitForFunction(() => /验证 Token.*HTTP 403/.test(document.querySelector('#result').textContent));
  assert.equal(await page.locator('#cloud-token').inputValue(), '');
  await page.locator('#cloud-method').selectOption('email');
  await page.evaluate(() => document.activeElement?.blur());
  const card = page.locator('form');
  if (!checkOnly) await card.screenshot({ path: join(out, 'cloud-sign-in.png') });
  await page.locator('#cloud-email').fill(exampleEmail);
  await page.locator('#cloud-start').click();
  await page.locator('#cloud-code:enabled').waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  if (!checkOnly) await card.screenshot({ path: join(out, 'cloud-email-code.png') });
  await page.locator('#cloud-code').fill(code);
  await page.locator('#cloud-verify').click();
  await page.locator('#cloud-printer:enabled').selectOption('DEMO001');
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#result').textContent.includes('已保存云端打印机'));
  await page.locator('#test').click();
  await page.waitForFunction(() => document.querySelector('#result').textContent.includes('连接成功'));
  await page.evaluate(() => document.activeElement?.blur());
  if (!checkOnly) await card.screenshot({ path: join(out, 'cloud-printer.png') });
  assert.deepEqual(errors, []);
  console.log('Studio language was applied to the inspector, local guide, and SVGs in all eight languages with simulated data.');
} finally {
  await browser.close();
}
