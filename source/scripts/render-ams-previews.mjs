import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PrinterState } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/state.js';
import { displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const outputDir = dirname(sourceRoot.slice(0, -1));
const workspace = dirname(outputDir);
const toolchain = join(workspace, '.toolchain');
const pkg = JSON.parse(readFileSync(join(sourceRoot, 'com.ulanzi.bambudeck.ulanziPlugin/package.json'), 'utf8'));
const release = pkg.version.replace(/^([0-9]+\.[0-9]+)\.0(?=-|$)/, '$1');
const outDir = join(outputDir, `previews-R${release}`);
mkdirSync(outDir, { recursive: true });

const playwrightEntry = resolve(process.env.BAMBUDECK_PLAYWRIGHT_ENTRY ?? join(toolchain, 'visual-test/node_modules/playwright/index.mjs'));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(toolchain, 'browsers');
const { chromium } = await import(pathToFileURL(playwrightEntry).href);

const viewOf = (print, extra = {}) => {
  const state = new PrinterState('SIMULATOR001');
  state.merge({ print }, 1000, 1000);
  return { ...state.snapshot(), link: 'online', freshness: 'live', printerName: 'X1C', ...extra };
};

const unit = (id, specs) => ({
  id: String(id),
  home_flag: '128',
  tray: specs.map((spec, idx) => {
    if (spec === 'empty') return { id: String(idx), state: 0, tray_type: '' };
    if (spec === 'unknown') return { id: String(idx), state: 1, tray_type: '' };
    const [type, color, remain = 60] = spec;
    return { id: String(idx), state: 9, tray_type: type, tray_color: `${color}FF`, remain };
  })
});

const amsA = unit(0, [['PLA', 'C7CACD', 80], ['PLA', '1A1D1F', 52], ['PLA', 'F8B724', 65], ['PLA', 'EC5823', 40]]);
const amsB = unit(1, [['PETG', 'E67324', 91], ['PETG', 'FFFFFF', 0], 'empty', 'empty']);
const amsC = unit(2, ['unknown', ['PLA', 'E85B2A', 70], ['PLA', 'EC8429', 55], ['PLA', 'F9BF1B', 35]]);
const amsD = unit(3, ['empty', 'unknown', ['PLA', 'F2F4F6', 60], 'empty']);
const amsHT = unit(128, [['ASA', '3D8DF2', 73]]);
const amsLite = {
  id: '0',
  tray: [
    { id: '0', state: 9, tray_type: 'PLA', tray_color: '000000FF', remain: 0 },
    { id: '1', state: 9, tray_type: 'PLA', tray_color: 'FFFFFFFF', remain: 0 },
    { id: '2', state: 9, tray_type: 'PETG', tray_color: '39E75FFF', remain: 0 },
    { id: '3', state: 0, tray_type: '' }
  ]
};
const extSpool = { id: '254', tray_type: 'TPU', tray_color: 'E7B93CFF', remain: 0 };

const cases = [
  // Scheme A: AMS Overview
  {
    name: 'schemeA-1-ams',
    title: '方案A · 1×AMS',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } })
  },
  {
    name: 'schemeA-2-ams',
    title: '方案A · 2×AMS',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } })
  },
  {
    name: 'schemeA-3-ams',
    title: '方案A · 3×AMS',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB, amsC] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } })
  },
  {
    name: 'schemeA-4-ams',
    title: '方案A · 4×AMS',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB, amsC, amsD] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } })
  },
  {
    name: 'schemeA-5-ams-p1',
    title: '方案A · 5×AMS(P1)',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB, amsC, amsD, amsHT] }, extruder: { state: 0, info: [{ id: 0, snow: 128 << 8 }] } }),
    options: { page: 0 }
  },
  {
    name: 'schemeA-5-ams-p2',
    title: '方案A · 5×AMS(P2)',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB, amsC, amsD, amsHT] }, extruder: { state: 0, info: [{ id: 0, snow: 128 << 8 }] } }),
    options: { page: 1 }
  },
  {
    name: 'schemeA-ams-lite',
    title: '方案A · AMS Lite',
    action: 'amsOverview',
    view: viewOf({ ams: { tray_now: '2', ams: [amsLite] } })
  },
  {
    name: 'schemeA-ams-ht',
    title: '方案A · AMS HT',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsHT] }, extruder: { state: 0, info: [{ id: 0, snow: 128 << 8 }] } })
  },
  {
    name: 'schemeA-external-only',
    title: '方案A · 仅外置料架',
    action: 'amsOverview',
    view: viewOf({ ams: { tray_now: '254', ams: [] }, vt_tray: extSpool })
  },
  {
    name: 'schemeA-ams-plus-external',
    title: '方案A · 2×AMS+外置',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB] }, vt_tray: extSpool, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } })
  },
  {
    name: 'schemeA-black-white-empty',
    title: '方案A · 黑/白/空/未知',
    action: 'amsOverview',
    view: viewOf({
      ams: {
        ams: [
          unit(0, [['PLA', '000000', 50], ['PLA', '181A1C', 40], 'empty', ['PLA', 'FFFFFF', 80]]),
          unit(1, ['empty', ['PLA', '000000', 70], 'unknown', ['PLA', '39E75F', 90]])
        ]
      },
      extruder: { state: 0, info: [{ id: 0, snow: (1 << 8) | 3 }] }
    })
  },
  {
    name: 'schemeA-stale',
    title: '方案A · 陈旧态',
    action: 'amsOverview',
    view: viewOf({ ams: { ams: [amsA, amsB, amsC, amsD] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } }, { freshness: 'stale' })
  },

  // Scheme B: Current AMS
  {
    name: 'schemeB-ams-a-52',
    title: '方案B · AMS A 02·PLA',
    action: 'amsCurrent',
    view: viewOf({ ams: { ams: [amsA, amsB] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } })
  },
  {
    name: 'schemeB-ams-b-swap',
    title: '方案B · 切槽B 白PETG',
    action: 'amsCurrent',
    view: viewOf({ ams: { ams: [amsA, amsB] }, extruder: { state: 0, info: [{ id: 0, snow: (1 << 8) | 1 }] } })
  },
  {
    name: 'schemeB-ams-lite',
    title: '方案B · AMS Lite黑/空',
    action: 'amsCurrent',
    view: viewOf({ ams: { tray_now: '0', ams: [amsLite] } })
  },
  {
    name: 'schemeB-ams-ht',
    title: '方案B · AMS HT单槽',
    action: 'amsCurrent',
    view: viewOf({ ams: { ams: [amsHT] }, extruder: { state: 0, info: [{ id: 0, snow: 128 << 8 }] } })
  },
  {
    name: 'schemeB-external',
    title: '方案B · 外置料架',
    action: 'amsCurrent',
    view: viewOf({ ams: { tray_now: '254', ams: [amsA] }, vt_tray: extSpool })
  },
  {
    name: 'schemeB-nofeed',
    title: '方案B · 无进料',
    action: 'amsCurrent',
    view: viewOf({ ams: { tray_now: '255', ams: [amsA] } })
  },
  {
    name: 'schemeB-stale',
    title: '方案B · 陈旧态',
    action: 'amsCurrent',
    view: viewOf({ ams: { ams: [amsA] }, extruder: { state: 0, info: [{ id: 0, snow: 1 }] } }, { freshness: 'stale' })
  },
  {
    name: 'schemeB-en-external',
    title: '方案B · EN External',
    action: 'amsCurrent',
    lang: 'en',
    view: viewOf({ ams: { tray_now: '254', ams: [amsA] }, vt_tray: extSpool })
  }
];

const rendered = cases.map((item) => {
  const lang = item.lang || 'zh_CN';
  const model = displayModel(item.action, item.view, lang, 1000, item.options || {});
  const svg = renderKey(item.action, model, lang);
  writeFileSync(join(outDir, `${item.name}.svg`), svg);
  return { ...item, svg };
});

const browser = await chromium.launch({ headless: true });
try {
  // Exact 196x196 PNG for every single scenario (deviceScaleFactor: 1 -> exact 196x196 px!)
  const page = await browser.newPage({ viewport: { width: 196, height: 196 }, deviceScaleFactor: 1 });
  await page.route('**/*', (route) => route.abort());
  for (const item of rendered) {
    await page.setContent(`<!doctype html><style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:196px;height:196px}</style>${item.svg}`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `${item.name}.png`), omitBackground: true });
  }

  // Contact sheet showing 196x196 + simulated small Deck key scale (72x72)
  const sheetPage = await browser.newPage({ viewport: { width: 1120, height: 1520 }, deviceScaleFactor: 1 });
  await sheetPage.route('**/*', (route) => route.abort());
  const cardsHtml = rendered.map((item) => {
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(item.svg).toString('base64')}`;
    return `<div class="card">
      <div class="imgs">
        <img class="full" src="${dataUri}" width="196" height="196" alt="${item.name}">
        <div class="mini-wrap">
          <img class="mini" src="${dataUri}" width="72" height="72" alt="${item.name} mini">
          <span>72px</span>
        </div>
      </div>
      <div class="caption">${item.title}</div>
    </div>`;
  }).join('');
  await sheetPage.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    body{margin:0;padding:24px;background:#0C0F10;color:#F5F5F5;font-family:system-ui,-apple-system,PingFang SC,Microsoft YaHei,sans-serif}
    h1{margin:0 0 6px;font-size:24px;font-weight:700}
    p{margin:0 0 20px;color:#A0A0A0;font-size:14px}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}
    .card{background:#161B1D;border:1px solid #262E32;border-radius:14px;padding:12px;display:flex;flex-direction:column;align-items:center}
    .imgs{display:flex;align-items:flex-end;gap:10px}
    .mini-wrap{display:flex;flex-direction:column;align-items:center;gap:4px;color:#A0A0A0;font-size:11px}
    .caption{margin-top:10px;font-size:13px;color:#D6DCE0;font-weight:600;text-align:center}
  </style></head><body>
    <h1>Bambu Deck R${release} — AMS 显示优化 196×196 &amp; 小屏实测预览</h1>
    <p>左侧 196×196 实际输出像素，右侧 72×72 模拟物理 Deck 按键小屏可读性</p>
    <div class="grid">${cardsHtml}</div>
  </body></html>`);
  await sheetPage.evaluate(() => document.fonts.ready);
  await sheetPage.screenshot({ path: join(outDir, 'ams-preview-matrix.png'), fullPage: true });
} finally {
  await browser.close();
}

console.log(`Rendered ${rendered.length} AMS 196x196 previews + matrix to ${outDir}`);
