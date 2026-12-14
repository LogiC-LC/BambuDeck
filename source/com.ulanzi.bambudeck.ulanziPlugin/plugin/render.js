import localeApi from '../assets/i18n/locales.js';
import { amsModel } from './ams/display.js';

export const labels = Object.fromEntries(localeApi.codes.map((code) => [code, localeApi.data[code].keys]));

const color = {
  background: '#191e1c', edge: '#303933', text: '#f2f6f3', muted: '#afbeb5',
  green: '#61e98e', amber: '#ffc270', red: '#ff8686', gray: '#a9b4ad', track: '#303c35'
};
const amsTheme = {
  bg: '#141819',
  edge: '#22282B',
  highlight: '#39E75F',
  text: '#F5F5F5',
  muted: '#A0A0A0',
  empty: '#303438',
  emptyStroke: '#4C535A',
  emptyDash: '#596169',
  divider: '#2A3135',
  darkRim: '#808A92',
  lightRim: '#AEB6BE',
  extPill: '#22292D',
  extPillStroke: '#3A4348',
  stale: '#FFC270'
};
const amsUnknownPattern = '<pattern id="ams-unk" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#464C52"/><line x1="0" y1="0" x2="0" y2="8" stroke="#757D85" stroke-width="3.5"/></pattern>';
const icons = {
  progress: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  remaining: '<path d="M6 3h12M6 21h12M7 3c0 5 1 6 5 9-4 3-5 4-5 9m10-18c0 5-1 6-5 9 4 3 5 4 5 9"/>',
  eta: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 3v6m8-6v6M4 11h16m-9 5h4"/>',
  nozzle: '<path d="M7 5h10v6l-5 5-5-5V5zm2-3v3m6-3v3m-3 14v2"/>',
  bed: '<path d="M4 16h16v3H4zm3-4c2-1-1-4 1-6m4 6c2-1-1-4 1-6m4 6c2-1-1-4 1-6"/>',
  chamber: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="m7 15 3-6 3 6 4-6"/>',
  layers: '<path d="m12 4 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 17l9 5 9-5"/>',
  fan: '<circle cx="12" cy="12" r="2"/><path d="M11 10C7 8 6 4 10 3c4-1 4 4 3 7m1 2c4-3 8-1 7 3-1 4-5 2-8-1m-2 0c0 5-3 8-6 5-3-3 1-6 5-6"/>',
  status: '<path d="M3 12h5l2-5 4 10 2-5h5"/>',
  online: '<path d="M3 9c5-5 13-5 18 0M6 12c3-3 9-3 12 0m-9 3c2-2 4-2 6 0"/><circle cx="12" cy="18" r=".8"/>',
  job: '<path d="M6 3h8l4 4v14H6zM13 3v5h5M9 12h6m-6 4h6"/>',
  reconnect: '<path d="M20 10a8 8 0 1 0-2 8m2-14v6h-6"/>',
  amsOverview: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M8 8v8m4-8v8m4-8v8"/>',
  amsSlot: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M17 18h4"/>',
  amsCurrent: '<circle cx="9" cy="10" r="6"/><circle cx="9" cy="10" r="2"/><path d="M9 16h8l3 4"/>',
  amsEnvironment: '<path d="M9 5v9a4 4 0 1 0 4 0V5a2 2 0 0 0-4 0Zm2 4v8m6-8 2-4 2 4a2 2 0 1 1-4 0Z"/>',
  amsDrying: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 16c4-3-3-5 1-8m6 8c4-3-3-5 1-8"/>',
  printerPrev: '<path d="m14 5-7 7 7 7m-6-7h13"/>',
  printerNext: '<path d="m14 5 7 7-7 7M3 12h17"/>',
  printerSelect: '<path d="M12 3a7 7 0 0 0-7 7c0 5 7 11 7 11s7-6 7-11a7 7 0 0 0-7-7Z"/><circle cx="12" cy="10" r="2"/>',
  printerCurrent: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8m-7 4h6l-3 3Zm-1 6h8"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  fault: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v.1"/>',
  paused: '<circle cx="12" cy="12" r="9"/><path d="M10 8v8m4-8v8"/>',
  idle: '<circle cx="12" cy="12" r="9"/><path d="M9 12h6"/>',
  offline: '<path d="M3 9c3-3 7-4 10-3m8 3c-1-1-2-2-4-2M6 12c2-2 5-2 8-2m-5 5c2-2 4-2 6 0m-3 3v.1M4 3l16 17"/>'
};
const actionIds = Object.keys(icons);
export const legacyActions = Object.freeze(actionIds.slice(0, 12));
export const actions = Object.freeze(actionIds.slice(0, actionIds.indexOf('ok')));
const xmlEntities = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' };
export const escapeXml = (value) => String(value)
  .replace(/[\u0000-\u001f\u007f\ufffe\uffff]/g, ' ')
  .replace(/[<>&"']/g, (char) => xmlEntities[char]);

function text(value, y, size, fill = color.text, weight = 700, x = 98, anchor = 'middle') {
  return `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
}

function icon(name, x, y, size, stroke = color.green) {
  return `<g transform="translate(${x} ${y}) scale(${size / 24})" fill="none" stroke="${stroke}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</g>`;
}

const CJK_FONTS = {
  zh_HK: ',PingFang HK,Microsoft JhengHei',
  zh_CN: ',PingFang SC,Microsoft YaHei',
  ja_JP: ',Hiragino Sans,Yu Gothic',
  ko_KR: ',Apple SD Gothic Neo,Malgun Gothic'
};

function keySvg(body, language = 'en') {
  const tag = localeApi.data[language]?.tag ?? 'en';
  const font = `system-ui,Segoe UI${CJK_FONTS[language] ?? ''},sans-serif`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xml:lang="${tag}" width="196" height="196" viewBox="0 0 196 196"><rect x="1" y="1" width="194" height="194" rx="22" fill="${color.background}" stroke="${color.edge}" stroke-width="2"/><g font-family="${font}">${body}</g></svg>`;
}

function amsKeySvg(body, language = 'en', defs = '') {
  const tag = localeApi.data[language]?.tag ?? 'en';
  const font = `system-ui,Segoe UI${CJK_FONTS[language] ?? ''},sans-serif`;
  const defsXml = defs ? `<defs>${defs}</defs>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" xml:lang="${tag}" width="196" height="196" viewBox="0 0 196 196">${defsXml}<rect x="0.75" y="0.75" width="194.5" height="194.5" rx="22" fill="${amsTheme.bg}" stroke="${amsTheme.edge}" stroke-width="1.5"/><g font-family="${font}">${body}</g></svg>`;
}

function hexRgb(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function hexLuminance(hex) {
  const rgb = hexRgb(hex);
  if (!rgb) return 0.5;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

function isNearHighlightGreen(hex) {
  const rgb = hexRgb(hex);
  if (!rgb) return false;
  return rgb[1] >= 150 && rgb[1] - rgb[0] >= 45 && rgb[1] - rgb[2] >= 45;
}

const px = (value) => Number(value.toFixed(1));

function textUnits(value) {
  let units = 0;
  for (const { segment } of segmenter.segment(value)) {
    if (/^[ ilI1.,'’·]$/.test(segment)) units += .36;
    else if (/^[MWmw@%]$/.test(segment)) units += .94;
    else if (/^\p{Script=Latin}/u.test(segment)) units += segment === segment.toUpperCase() ? .75 : .64;
    else if (/^[\x20-\x7e]$/.test(segment)) units += .62;
    else units += 1.04;
  }
  return Math.max(units, 1);
}

function truncateText(value, maxUnits) {
  let result = '';
  let units = 0;
  for (const { segment } of segmenter.segment(value)) {
    const step = /^[\x20-\x7e·]$/.test(segment) ? 0.65 : 1.04;
    if (units + step > maxUnits) return result.trimEnd() + '…';
    result += segment;
    units += step;
  }
  return result;
}

function renderAmsSwatch(x, y, w, h, rx, swatch, activeStroke = 3.5) {
  const parts = [];
  if (swatch.state === 'empty') {
    const sw = swatch.current ? activeStroke : 1.25;
    const inset = sw / 2;
    const stroke = swatch.current ? amsTheme.highlight : amsTheme.emptyStroke;
    parts.push(`<rect x="${px(x + inset)}" y="${px(y + inset)}" width="${px(w - sw)}" height="${px(h - sw)}" rx="${px(Math.max(2, rx - inset * 0.5))}" fill="${amsTheme.empty}" stroke="${stroke}" stroke-width="${sw}"/>`);
    if (!swatch.current) {
      const dashW = Math.min(12, Math.max(6, w * 0.28));
      const cx = x + w / 2;
      const cy = y + h / 2;
      parts.push(`<line x1="${px(cx - dashW / 2)}" y1="${px(cy)}" x2="${px(cx + dashW / 2)}" y2="${px(cy)}" stroke="${amsTheme.emptyDash}" stroke-width="2" stroke-linecap="round"/>`);
    }
    return parts.join('');
  }

  if (swatch.state === 'unknown') {
    const sw = swatch.current ? activeStroke : 1.25;
    const inset = sw / 2;
    const stroke = swatch.current ? amsTheme.highlight : '#616971';
    parts.push(`<rect x="${px(x + inset)}" y="${px(y + inset)}" width="${px(w - sw)}" height="${px(h - sw)}" rx="${px(Math.max(2, rx - inset * 0.5))}" fill="url(#ams-unk)" stroke="${stroke}" stroke-width="${sw}"/>`);
    return parts.join('');
  }

  const lum = hexLuminance(swatch.color);
  const dark = lum < 0.14;
  const light = lum > 0.85;
  const sw = swatch.current ? activeStroke : dark ? 1.5 : light ? 1.25 : 0;
  const inset = sw / 2;
  const innerRx = Math.max(2, rx - inset * 0.5);
  const strokeAttr = sw ? ` stroke="${swatch.current ? amsTheme.highlight : dark ? amsTheme.darkRim : amsTheme.lightRim}" stroke-width="${sw}"` : '';
  parts.push(`<rect x="${px(x + inset)}" y="${px(y + inset)}" width="${px(w - sw)}" height="${px(h - sw)}" rx="${px(innerRx)}" fill="${swatch.color}"${strokeAttr}/>`);

  if (dark) {
    const pad = sw ? sw + 2 : 3;
    const sheenW = Math.max(4, w - pad * 2);
    const sheenH = Math.min(8, Math.max(3, h * 0.13));
    parts.push(`<rect x="${px(x + pad)}" y="${px(y + pad)}" width="${px(sheenW)}" height="${px(sheenH)}" rx="${px(Math.max(1.5, sheenH / 2))}" fill="#FFFFFF" fill-opacity="0.18"/>`);
  }

  if (swatch.current && isNearHighlightGreen(swatch.color)) {
    const gap = activeStroke + 0.75;
    parts.push(`<rect x="${px(x + gap)}" y="${px(y + gap)}" width="${px(w - gap * 2)}" height="${px(h - gap * 2)}" rx="${px(Math.max(2, rx - gap * 0.6))}" fill="none" stroke="${amsTheme.bg}" stroke-width="1.5"/>`);
  }

  return parts.join('');
}

function renderAmsDots(page, pages, y) {
  if (pages <= 1) return '';
  const spacing = 10;
  const startX = 98 - ((pages - 1) * spacing) / 2;
  return Array.from({ length: pages }, (_, i) => {
    const active = i === page;
    return `<circle cx="${px(startX + i * spacing)}" cy="${px(y)}" r="${active ? 3 : 2.2}" fill="${active ? amsTheme.highlight : '#4A5258'}"/>`;
  }).join('');
}

function renderAmsHeader(iconName, label, y, iconColor, maxWidth = 134, maxFont = 24) {
  const iconSize = 26;
  const gap = 8;
  const safeLabel = truncateText(label, 14);
  const fontSize = Math.max(14, fit(safeLabel, maxFont, maxWidth));
  const estTextW = Math.min(maxWidth, textUnits(safeLabel) * fontSize);
  const totalW = iconSize + gap + estTextW;
  const startX = Math.max(14, (196 - totalW) / 2);
  const textY = y + iconSize / 2 + fontSize * 0.36;
  return icon(iconName, px(startX), px(y), iconSize, iconColor)
    + text(safeLabel, px(textY), fontSize, amsTheme.text, 750, px(startX + iconSize + gap), 'start');
}

function renderAmsOverview(model, locale) {
  const rows = model.rows ?? [];
  const stale = Boolean(model.footer);
  const paged = (model.pages ?? 1) > 1;
  const hasUnknown = rows.some((row) => row.trays.some((item) => item.state === 'unknown'));
  const defs = hasUnknown ? amsUnknownPattern : '';
  let body = '';

  if (!rows.length) {
    body += icon('amsOverview', 68, stale ? 34 : 42, 60, amsTheme.highlight);
    body += text('--', stale ? 136 : 144, 34, amsTheme.muted, 700);
    if (stale) body += text(model.footer, 182, fit(model.footer, 14, 170), amsTheme.stale, 700);
    return amsKeySvg(body, locale, defs);
  }

  if (rows.length === 1) {
    const [row] = rows;
    const isExt = row.kind === 'external';
    const hasActive = row.trays.some((item) => item.current);
    const headerY = stale ? 14 : 20;
    const iconName = isExt ? 'amsSlot' : 'amsOverview';
    const iconColor = isExt && !hasActive ? amsTheme.muted : amsTheme.highlight;
    body += renderAmsHeader(iconName, row.label, headerY, iconColor, 134, 24);

    const swatchY = stale ? 56 : 64;
    const bottomY = stale ? 154 : paged ? 166 : 172;
    const swatchH = bottomY - swatchY;
    const count = row.trays.length;
    const layout = count === 1 ? { w: 104, gap: 0, rx: 14, startX: 46 }
      : count === 2 ? { w: 74, gap: 16, rx: 12, startX: 16 }
      : count === 3 ? { w: 50, gap: 9, rx: 11, startX: 14 }
      : { w: 36, gap: 8, rx: 10, startX: 14 };

    row.trays.forEach((swatch, i) => {
      const sx = layout.startX + i * (layout.w + layout.gap);
      body += renderAmsSwatch(sx, swatchY, layout.w, swatchH, layout.rx, swatch, count === 1 ? 4.5 : 4);
    });
    if (paged) body += renderAmsDots(model.page, model.pages, stale ? 163 : 184);
    if (stale) body += text(model.footer, 184, fit(model.footer, 14, 170), amsTheme.stale, 700);
    return amsKeySvg(body, locale, defs);
  }

  const count = rows.length;
  const topPad = stale ? 10 : paged ? 12 : 14;
  const bottomLimit = stale ? 160 : paged ? 174 : 182;
  const gap = count === 2 ? (stale ? 14 : 18) : count === 3 ? (stale ? 10 : 12) : (stale ? 8 : 9);
  const rowH = Math.floor((bottomLimit - topPad - gap * (count - 1)) / count);
  const usedH = rowH * count + gap * (count - 1);
  const startY = topPad + Math.floor((bottomLimit - topPad - usedH) / 2);
  const rx = count === 2 ? 9 : count === 3 ? 8 : 7;
  const activeStroke = count === 4 ? 3 : 3.5;

  const swatchStartX = 46;
  const swatchW = 30;
  const swatchGap = 6;

  rows.forEach((row, rowIndex) => {
    const ry = startY + rowIndex * (rowH + gap);
    const centerY = ry + rowH / 2;

    if (row.kind === 'external' && rowIndex > 0 && rows[rowIndex - 1].kind !== 'external') {
      const sepY = ry - gap / 2;
      body += `<line x1="14" y1="${px(sepY)}" x2="182" y2="${px(sepY)}" stroke="${amsTheme.divider}" stroke-width="1"/>`;
    }

    if (row.kind === 'external') {
      const pillH = Math.min(26, rowH - 2);
      const pillY = centerY - pillH / 2;
      const extLabel = row.shortLabel;
      const extFont = Math.max(10, fit(extLabel, count === 4 ? 12 : 14, 26));
      body += `<rect x="10" y="${px(pillY)}" width="30" height="${px(pillH)}" rx="6" fill="${amsTheme.extPill}" stroke="${amsTheme.extPillStroke}" stroke-width="1"/>`;
      body += text(extLabel, px(centerY + extFont * 0.36), extFont, '#D4DCE0', 700, 25);
    } else if (count === 2 && row.stackedPrefix) {
      body += text(row.stackedPrefix, px(centerY - 10), 12, '#B0B8BC', 750, 25);
      body += text(row.shortLabel, px(centerY + 17), 26, amsTheme.text, 800, 25);
    } else {
      const maxSize = count === 2 ? 22 : count === 3 ? 21 : 19;
      const labelFont = Math.max(11, fit(row.shortLabel, maxSize, 32));
      body += text(row.shortLabel, px(centerY + labelFont * 0.36), labelFont, amsTheme.text, 800, 25);
    }

    if (row.trays.length === 1) {
      const single = row.trays[0];
      const sw = 38;
      body += renderAmsSwatch(swatchStartX, ry, sw, rowH, rx, single, activeStroke);
      if (single.type) {
        const typeLabel = truncateText(single.type, 10);
        const typeSize = Math.max(12, fit(typeLabel, count === 4 ? 15 : 18, 90));
        body += text(typeLabel, px(centerY + typeSize * 0.36), typeSize, single.current ? amsTheme.highlight : amsTheme.muted, 700, swatchStartX + sw + 10, 'start');
      }
    } else {
      row.trays.forEach((swatch, colIndex) => {
        const sx = swatchStartX + colIndex * (swatchW + swatchGap);
        body += renderAmsSwatch(sx, ry, swatchW, rowH, rx, swatch, activeStroke);
      });
    }
  });

  if (paged) body += renderAmsDots(model.page, model.pages, stale ? 166 : 186);
  if (stale) body += text(model.footer, 185, fit(model.footer, 14, 170), amsTheme.stale, 700);
  return amsKeySvg(body, locale, defs);
}

function renderAmsCurrent(model, locale) {
  const trays = model.trays ?? [];
  const stale = Boolean(model.footer);
  const hasUnknown = trays.some((item) => item.state === 'unknown');
  const defs = hasUnknown ? amsUnknownPattern : '';
  let body = '';

  const headerY = stale ? 14 : 18;
  const iconName = model.isExternal ? 'amsSlot' : 'amsOverview';
  const iconColor = model.isExternal && !model.hasActive ? amsTheme.muted : amsTheme.highlight;
  body += renderAmsHeader(iconName, model.unitName || 'AMS', headerY, iconColor, 134, 24);

  const swatchY = stale ? 50 : 58;
  const swatchH = stale ? 58 : 66;
  if (!trays.length) {
    body += text('--', px(swatchY + swatchH * 0.65), 34, amsTheme.muted, 700);
  } else {
    const count = trays.length;
    const layout = count === 1 ? { w: 96, gap: 0, rx: 12, startX: 50 }
      : count === 2 ? { w: 72, gap: 16, rx: 11, startX: 18 }
      : count === 3 ? { w: 50, gap: 9, rx: 10, startX: 14 }
      : { w: 36, gap: 8, rx: 9, startX: 14 };
    trays.forEach((swatch, i) => {
      const sx = layout.startX + i * (layout.w + layout.gap);
      body += renderAmsSwatch(sx, swatchY, layout.w, swatchH, layout.rx, swatch, 4);
    });
  }

  const divY = stale ? 116 : 136;
  body += `<line x1="14" y1="${divY}" x2="182" y2="${divY}" stroke="${amsTheme.divider}" stroke-width="1.5"/>`;

  const infoY = stale ? 147 : 169;
  const vTop = divY + 8;
  const vBot = stale ? 155 : 180;
  body += `<line x1="127" y1="${vTop}" x2="127" y2="${vBot}" stroke="${amsTheme.divider}" stroke-width="1.5"/>`;

  const leftText = truncateText(model.slotLabel || '--', 13);
  const leftSize = Math.max(12, fit(leftText, 22, 108));
  const leftFill = model.hasActive ? amsTheme.highlight : amsTheme.muted;
  body += text(leftText, infoY, leftSize, leftFill, 750, 69);

  const rightText = model.remainLabel || '--';
  const rightSize = Math.max(14, fit(rightText, 22, 54));
  const rightFill = model.remainKnown ? amsTheme.highlight : amsTheme.muted;
  body += text(rightText, infoY, rightSize, rightFill, 750, 156);

  if (stale) body += text(model.footer, 184, fit(model.footer, 14, 170), amsTheme.stale, 700);
  return amsKeySvg(body, locale, defs);
}

export const svgData = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
export const catalogueIcon = (id) => keySvg(icon(id, 57, 57, 82));

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
function jobLines(value) {
  if (!value) return ['--'];
  const wrapped = [''];
  let width = 0;
  for (const { segment } of segmenter.segment(value)) {
    const units = /^[\x20-\x7e]$/.test(segment) ? 0.58 : 1;
    if (width + units > 6.6) {
      if (wrapped.length === 2) {
        wrapped[1] = Array.from(segmenter.segment(wrapped[1]), ({ segment }) => segment).slice(0, -2).join('').trimEnd() + '…';
        break;
      }
      wrapped.push('');
      width = 0;
    }
    wrapped[wrapped.length - 1] += segment;
    width += units;
  }
  return wrapped;
}

function fit(value, maximum, width) {
  let units = 0;
  for (const { segment } of segmenter.segment(value)) {
    if (/^[ ilI1.,'’]$/.test(segment)) units += .34;
    else if (/^[MWmw@%]$/.test(segment)) units += .94;
    else if (/^\p{Script=Latin}/u.test(segment)) units += segment === segment.toUpperCase() ? .75 : .64;
    else if (/^[\x20-\x7e]$/.test(segment)) units += .62;
    else units += 1.04;
  }
  return Math.min(maximum, Math.floor(width / Math.max(units, 1)));
}

const round = (value) => value == null ? '--' : String(Math.round(value));
const twoDigits = (n) => String(n).padStart(2, '0');

export function displayModel(id, data, language = 'en', now = Date.now(), options = {}) {
  const t = labels[localeApi.normalize(language)];
  const { link, freshness } = data;
  const stale = freshness === 'stale';
  const footer = stale ? t.stale : '';
  if (id.startsWith('printer')) {
    const live = freshness === 'live';
    return {
      kind: 'message', value: data.printerName || '--', icon: id,
      tone: link === 'online' ? (live ? 'green' : 'amber') : link === 'connecting' || link === 'standby' ? 'amber' : 'gray',
      footer: (link === 'online' ? footer || (live ? t.onlineValue : t.waiting) : t[link] || t.unconfigured)
        + (id === 'printerSelect' && options.selected ? ` · ${t.selected}` : '')
    };
  }
  if (link !== 'online') {
    return {
      kind: 'message', value: t[link] || t.unconfigured, icon: link === 'offline' ? 'offline' : id,
      tone: ['offline', 'blocked'].includes(link) ? 'red'
        : ['connecting', 'reauth', 'rateLimited'].includes(link) ? 'amber' : 'gray',
      footer: id === 'reconnect' && ['connecting', 'offline'].includes(link) ? t.reconnectHint : ''
    };
  }
  if (id === 'online' || id === 'reconnect') {
    const waiting = freshness === 'waiting';
    return {
      kind: 'message', value: id === 'online' && waiting ? t.waiting : t.onlineValue,
      icon: id === 'online' ? (waiting ? 'online' : 'ok') : 'reconnect',
      tone: stale || waiting ? 'amber' : 'green',
      footer: footer || (waiting ? (data.cloud ? t.cloudMqtt : t.mqtt) : id === 'reconnect' ? t.reconnectHint : data.cloud ? t.cloudMqtt : t.mqtt)
    };
  }
  if (freshness === 'waiting') return { kind: 'message', value: '--', icon: id, tone: 'gray', footer: t.waiting };
  if (id.startsWith('ams')) return amsModel(id, data.ams, options, t, footer);
  switch (id) {
    case 'progress':
      return { kind: 'progress', value: round(data.progress), percent: data.progress ?? null, footer };
    case 'remaining':
      return {
        value: data.minutes == null ? '--' : data.minutes < 60 ? `${data.minutes}${t.minutes}`
          : `${Math.floor(data.minutes / 60)}${t.hours}${twoDigits(data.minutes % 60)}${t.minutes}`,
        footer
      };
    case 'eta': {
      if (data.eta == null) return { value: '--', footer };
      const eta = new Date(data.eta);
      const today = new Date(now);
      const days = Math.max(0, Math.round((Date.UTC(eta.getFullYear(), eta.getMonth(), eta.getDate())
        - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000));
      return {
        value: `${twoDigits(eta.getHours())}:${twoDigits(eta.getMinutes())}`,
        secondary: days ? `+${days} ${t.nextDays}` : t.localTime, footer
      };
    }
    case 'nozzle':
    case 'bed':
      return { value: round(data[id]), unit: data[id] == null ? '' : '°C',
        secondary: `${t.target} ${round(data[`${id}Target`])}${data[`${id}Target`] == null ? '' : '°C'}`, footer };
    case 'chamber':
      return { value: round(data.chamber), unit: data.chamber == null ? '' : '°C', footer };
    case 'layers':
      return { value: round(data.layer), secondary: `/ ${round(data.totalLayers)}`, footer };
    case 'fan':
      return { value: round(data.fan), unit: data.fan == null ? '' : '%', secondary: t.pwm, footer };
    case 'status': {
      const phase = data.phase || 'unknown';
      const tone = phase === 'fault' ? 'red' : phase === 'paused' || phase === 'preparing' ? 'amber'
        : phase === 'unknown' || phase === 'idle' ? 'gray' : 'green';
      const symbol = { finished: 'ok', fault: 'fault', paused: 'paused', idle: 'idle' }[phase];
      return { kind: 'message', value: t[phase], icon: symbol || 'status', tone, footer };
    }
    case 'job':
      return { kind: 'job', lines: jobLines(data.job), secondary: data.progress == null ? '' : `${round(data.progress)}%`, footer };
    default:
      return { value: '--', footer };
  }
}

export function renderKey(id, model, language = 'en') {
  const locale = localeApi.normalize(language);
  if (model.kind === 'amsOverview') return renderAmsOverview(model, locale);
  if (model.kind === 'amsCurrent') return renderAmsCurrent(model, locale);
  const t = labels[locale];
  const accent = color[model.tone] || color.green;
  let body = icon(id, 17, 16, 24, accent) + text(t[id], 35, fit(t[id], 18, 132), color.muted, 650, 48, 'start');
  const { value, kind, footer, secondary } = model;
  if (kind === 'progress') {
    const y = footer ? 109 : 117;
    body += `<circle cx="98" cy="${y}" r="54" fill="none" stroke="${color.track}" stroke-width="8"/>`;
    if (model.percent > 0) {
      const length = 2 * Math.PI * 54;
      body += `<circle cx="98" cy="${y}" r="54" fill="none" stroke="${accent}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(length * model.percent / 100).toFixed(2)} ${length}" transform="rotate(-90 98 ${y})"/>`;
    }
    body += text(model.percent === null ? value : `${value}%`, y + 14, value.length > 2 ? 33 : 41);
  } else if (kind === 'message') {
    body += icon(model.icon, 76, 60, 44, accent);
    body += text(value, 143, fit(value, 33, 170), accent);
  } else if (kind === 'filament') {
    body += `<rect x="30" y="53" width="136" height="9" rx="4" fill="${model.swatch || color.track}"/>`;
    body += text(value, 102, fit(value, 30, 167));
    if (model.caption) body += text(model.caption, 127, fit(model.caption, 16, 167), color.muted, 650);
  } else if (kind === 'job') {
    const y = model.lines.length === 1 ? 115 : 100;
    body += model.lines.map((line, index) => text(line, y + index * 30, 24)).join('');
  } else {
    const maximum = value.length >= 7 ? 30 : value.length >= 5 ? 42 : 57;
    const size = fit(value, maximum, model.unit ? 132 : 172);
    const unit = model.unit ? `<tspan font-size="23" fill="${color.muted}" dx="4">${model.unit}</tspan>` : '';
    body += `<text x="98" y="${secondary || footer ? 120 : 131}" fill="${color.text}" font-size="${size}" font-weight="750" text-anchor="middle">${escapeXml(value)}${unit}</text>`;
  }
  if (secondary) body += text(secondary, footer ? 149 : 160, fit(secondary, 19, 172), kind === 'job' ? accent : color.muted, 650);
  if (footer) body += text(footer, 180, fit(footer, 17, 172), model.footer === t.stale ? color.amber : color.muted, 650);
  return keySvg(body, locale);
}
