import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const output = fileURLToPath(new URL('../../', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const plugin = join(sourceRoot, 'com.ulanzi.bambudeck.ulanziPlugin');
const uuid = 'com.ulanzi.ulanzistudio.bambudeck';
const { version } = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
const release = version.replace(/^([0-9]+\.[0-9]+)\.0(?=-|$)/, '$1');
const previews = join(output, release === '1.0' ? 'previews' : `previews-R${release}`);
const icons = join(plugin, 'assets', 'icons');
mkdirSync(previews, { recursive: true });
mkdirSync(icons, { recursive: true });

const codes = ['zh_CN', 'zh_HK', 'en', 'de_DE', 'es_ES', 'ja_JP', 'ko_KR', 'pt_PT'];
const locales = Object.fromEntries(codes.map((code) => [
  code, JSON.parse(readFileSync(join(sourceRoot, 'i18n', `${code}.json`), 'utf8'))
]));
const standard = locales.en;
for (const [code, data] of Object.entries(locales)) {
  for (const section of ['keys', 'inspector', 'guide', 'catalogue', 'tooltips']) {
    const keys = Object.keys(data[section]).sort();
    if (JSON.stringify(keys) !== JSON.stringify(Object.keys(standard[section]).sort())
      || !Object.values(data[section]).every((entry) => typeof entry === 'string' && entry.trim())) {
      throw new Error(`Incomplete ${section} localization for ${code}`);
    }
  }
  if (!data.description?.trim() || data.catalogue.length !== 21 || data.tooltips.length !== 21) throw new Error(`Expected twenty-one action names for ${code}`);
}
const bundle = "// Generated from source/i18n by npm run assets.\n'use strict';\n" +
  `const bundledCopy = ${JSON.stringify(locales, null, 2)};\n` +
  "if (typeof module === 'object') module.exports = bundledCopy;\nelse globalThis.bambuCopy = bundledCopy;\n";
const shared = join(plugin, 'assets', 'i18n');
mkdirSync(shared, { recursive: true });
writeFileSync(join(shared, 'copy.js'), bundle);
const { actions, catalogueIcon, displayModel, renderKey } = await import(
  '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js');
const { default: localeApi } = await import('../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js');
const template = readFileSync(join(sourceRoot, 'scripts/token.template.html'), 'utf8');
function writeGuide(file, language, region) {
  const { tag, guide } = locales[language || 'en'];
  const domain = region === 'cn' ? 'makerworld.com.cn' : 'makerworld.com';
  const values = { ...guide, tag, language, regionCode: region, domain,
    cnSelected: region === 'cn' ? ' selected' : '',
    internationalSelected: region === 'cn' ? '' : ' selected',
    openSite: guide.openSite.replace('{domain}', domain) };
  const html = template.replace(/{{(\w+)}}/g, (_, key) => values[key]
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'));
  writeFileSync(join(plugin, 'property-inspector/help', file), html);
}
writeGuide('token.html', '', '');
for (const language of new Set(codes.map(localeApi.guideLanguage))) {
  for (const region of ['cn', 'international']) writeGuide(localeApi.guideFile(language, region), language, region);
}

const manifest = {
  Author: 'Bambu Deck', Name: 'Bambu Deck', Category: 'Bambu Deck', Description: standard.description,
  Icon: 'assets/icons/online.svg', CategoryIcon: 'assets/icons/online.svg',
  Banner: [
    'assets/banners/BambuDeck-01-print-monitor.png',
    'assets/banners/BambuDeck-02-actions.png',
    'assets/banners/BambuDeck-03-ams.png'
  ],
  Version: version, UUID: uuid, CodePath: 'plugin/app.js', Type: 'JavaScript',
  OS: [{ Platform: 'windows', MinimumVersion: '10' }, { Platform: 'mac', MinimumVersion: '12.0' }],
  Software: { MinVersion: '3.0.11' },
  Actions: actions.map((id, i) => ({
    Name: standard.catalogue[i], Tooltip: standard.tooltips[i], UUID: `${uuid}.${id}`, Icon: `assets/icons/${id}.svg`,
    Controllers: ['Keypad'], PropertyInspectorPath: 'property-inspector/inspector.html',
    States: [{ Name: standard.catalogue[i], Image: `assets/icons/${id}.svg` }]
  }))
};
const writeJson = (file, data) => writeFileSync(join(plugin, file), JSON.stringify(data, null, 2) + '\n');
writeJson('manifest.json', manifest);
for (const [language, data] of Object.entries(locales)) {
  const localized = {
    Name: manifest.Name, Category: manifest.Category, Description: data.description,
    Actions: actions.map((id, i) => ({
      UUID: `${uuid}.${id}`, Name: data.catalogue[i], Tooltip: data.tooltips[i],
      States: [{ Name: data.catalogue[i] }]
    }))
  };
  writeJson(`${language}.json`, localized);
}
for (const id of actions) writeFileSync(join(icons, `${id}.svg`), catalogueIcon(id));

const now = new Date(2026, 11, 8, 19, 0).getTime();
const sample = {
  link: 'online', freshness: 'live', progress: 68, minutes: 85, eta: now + 85 * 60_000,
  nozzle: 219.6, nozzleTarget: 220, bed: 59.6, bedTarget: 60, chamber: 36, layer: 142,
  totalLayers: 210, fan: 80, phase: 'printing', job: '机械臂支架_测试件', printerName: '工作台 X1C',
  ams: {
    current: { kind: 'tray', unit: 0, tray: 0, source: 'feed' },
    external: [{ tray: 254, type: 'TPU', status: 'unknown-remain', color: '#E7DA79', present: true, remain: null }],
    units: [
      { id: 0, temperature: 31, humidity: 22, drying: 47, zones: [], trays: [
        { tray: 0, type: 'PLA Matte', status: 'loaded', color: '#66A0EA', present: true, stable: true, remain: 64 },
        { tray: 1, type: 'PETG', status: 'unknown-remain', color: '#E38270', present: true, stable: true, remain: null },
        { tray: 2, type: '', status: 'empty', color: null, present: false, stable: false, remain: null }
      ] },
      { id: 128, temperature: 35, level: 3, drying: 0, zones: [], trays: [
        { tray: 0, type: 'ASA', status: 'loaded', color: '#C6D8D0', present: true, stable: true, remain: 16 }
      ] }
    ]
  }
};
const samples = actions.map((id) => [id, renderKey(id, displayModel(id, sample, 'zh_CN', now), 'zh_CN')]);
for (const [id, svg] of samples) writeFileSync(join(previews, `${id}.svg`), svg);

function overview(filename, title, subtitle, cards, columns) {
  const gaps = 16;
  const margin = 35;
  const y = 117;
  const width = margin * 2 + 196 * columns + gaps * (columns - 1);
  const rows = Math.ceil(cards.length / columns);
  const height = y + 196 * rows + gaps * (rows - 1) + margin;
  const tiles = cards.map((svg, i) => `<g transform="translate(${margin + i % columns * (196 + gaps)} ${y + Math.floor(i / columns) * (196 + gaps)})">${svg.slice(svg.indexOf('>') + 1, -6)}</g>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" rx="22" fill="#101512"/><g font-family="system-ui,Segoe UI,PingFang SC,Microsoft YaHei,sans-serif"><text x="${margin}" y="53" fill="#f2f6f3" font-size="33" font-weight="750">${title}</text><text x="${margin}" y="83" fill="#afbeb5" font-size="16">${subtitle}</text></g>${tiles}</svg>`;
  writeFileSync(join(previews, filename), svg);
}
overview('overview.svg', `Bambu Deck R${release}`, '21 个按键 · 模拟打印数据', samples.map(([, svg]) => svg), 4);
const states = [
  ['status', { ...sample, phase: 'paused' }], ['status', { ...sample, phase: 'finished' }],
  ['status', { ...sample, phase: 'fault' }], ['progress', { ...sample, progress: 0 }],
  ['online', { link: 'unconfigured' }], ['online', { link: 'connecting' }],
  ['online', { link: 'offline' }], ['nozzle', { ...sample, freshness: 'stale' }]
];
overview('states.svg', 'Bambu Deck · 状态预览', '模拟数据 · 打印状态、零值与连接状态', states.map(([id, data]) =>
  renderKey(id, displayModel(id, data, 'zh_CN', now), 'zh_CN')), 4);
