import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const entry = process.env.BAMBUDECK_PLAYWRIGHT_ENTRY;
if (!entry) throw new Error('Point BAMBUDECK_PLAYWRIGHT_ENTRY to a development copy of Playwright.');
const { chromium } = await import(pathToFileURL(entry).href);
const pkg = new URL('../com.ulanzi.bambudeck.ulanziPlugin/package.json', import.meta.url);
const { version } = JSON.parse(readFileSync(pkg, 'utf8'));
const release = version.replace(/^([0-9]+\.[0-9]+)\.0(?=-|$)/, '$1');
const out = fileURLToPath(new URL(`../../previews-R${release}/`, import.meta.url));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 980, height: 880 }, deviceScaleFactor: 2 });
  await page.route('**/*', (route) => route.abort());
  for (const file of readdirSync(out).filter((name) => name.endsWith('.svg'))) {
    const svg = readFileSync(join(out, file), 'utf8');
    await page.setContent(`<!doctype html><style>html,body{margin:0}svg{display:block}</style>${svg}`);
    await page.evaluate(() => document.fonts.ready);
    await page.locator('svg').screenshot({ path: join(out, file.replace(/\.svg$/, '.png')), omitBackground: true });
  }
  const inspector = fileURLToPath(new URL('../com.ulanzi.bambudeck.ulanziPlugin/property-inspector/', import.meta.url));
  const html = readFileSync(join(inspector, 'inspector.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const css = readFileSync(join(inspector, 'inspector.css'), 'utf8');
  await page.setViewportSize({ width: 480, height: 360 });
  await page.setContent(html.replace(/<link[^>]*>/, `<style>${css}</style>`));
  await page.locator('#name').fill('工作台打印机');
  await page.locator('#ip').fill('192.0.2.10');
  await page.locator('#serial').fill('SIMULATOR001');
  await page.evaluate(() => {
    document.querySelector('#code').placeholder = '••••••••';
    document.querySelector('#code-hint').textContent = '已保存访问码，留空则保留。';
    for (const button of document.querySelectorAll('button')) button.disabled = false;
    const result = document.querySelector('#result');
    result.dataset.tone = 'ok';
    result.textContent = '连接成功，已收到打印数据。';
  });
  await page.locator('form').screenshot({ path: join(out, 'inspector.png') });
} finally {
  await browser.close();
}
