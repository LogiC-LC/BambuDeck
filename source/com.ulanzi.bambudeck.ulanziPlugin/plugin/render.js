import localeApi from '../assets/i18n/locales.js';

export const labels = Object.fromEntries(localeApi.codes.map((code) => [code, localeApi.data[code].keys]));

const color = {
  background: '#191e1c', edge: '#303933', text: '#f2f6f3', muted: '#afbeb5',
  green: '#61e98e', amber: '#ffc270', red: '#ff8686', gray: '#a9b4ad', track: '#303c35'
};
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
  ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  fault: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v.1"/>',
  paused: '<circle cx="12" cy="12" r="9"/><path d="M10 8v8m4-8v8"/>',
  idle: '<circle cx="12" cy="12" r="9"/><path d="M9 12h6"/>',
  offline: '<path d="M3 9c3-3 7-4 10-3m8 3c-1-1-2-2-4-2M6 12c2-2 5-2 8-2m-5 5c2-2 4-2 6 0m-3 3v.1M4 3l16 17"/>'
};
const actionIds = Object.keys(icons).slice(0, 12);
export const actions = Object.freeze(actionIds);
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
  zh_CN: ',PingFang SC,Microsoft YaHei',
  ja_JP: ',Hiragino Sans,Yu Gothic',
  ko_KR: ',Apple SD Gothic Neo,Malgun Gothic'
};

function keySvg(body, language = 'zh_CN') {
  const tag = localeApi.data[language]?.tag ?? 'zh-CN';
  const font = `system-ui,Segoe UI${CJK_FONTS[language] ?? ''},sans-serif`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xml:lang="${tag}" width="196" height="196" viewBox="0 0 196 196"><rect x="1" y="1" width="194" height="194" rx="22" fill="${color.background}" stroke="${color.edge}" stroke-width="2"/><g font-family="${font}">${body}</g></svg>`;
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

export function displayModel(id, data, language = 'zh_CN', now = Date.now()) {
  const t = labels[localeApi.normalize(language)];
  const { link, freshness } = data;
  const stale = freshness === 'stale';
  const footer = stale ? t.stale : '';
  if (link !== 'online') {
    return {
      kind: 'message', value: t[link] || t.unconfigured, icon: link === 'offline' ? 'offline' : id,
      tone: ['offline', 'blocked'].includes(link) ? 'red'
        : ['connecting', 'reauth', 'rateLimited'].includes(link) ? 'amber' : 'gray',
      footer: id === 'reconnect' && ['connecting', 'offline'].includes(link) ? t.reconnectHint : ''
    };
  }
  if (id === 'online' || id === 'reconnect') {
    return {
      kind: 'message', value: t.onlineValue, icon: id === 'online' ? 'ok' : 'reconnect',
      tone: stale ? 'amber' : 'green',
      footer: footer || (freshness === 'waiting' ? t.waiting : id === 'reconnect' ? t.reconnectHint : data.cloud ? t.cloudMqtt : t.mqtt)
    };
  }
  if (freshness === 'waiting') return { kind: 'message', value: '--', icon: id, tone: 'gray', footer: t.waiting };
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

export function renderKey(id, model, language = 'zh_CN') {
  const locale = localeApi.normalize(language);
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
