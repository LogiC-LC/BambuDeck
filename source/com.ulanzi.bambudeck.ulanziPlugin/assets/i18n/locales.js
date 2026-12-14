'use strict';

const localeApi = (() => {
  const data = typeof module === 'object' ? require('./copy.js') : globalThis.bambuCopy;
  const codes = Object.keys(data);
  const byLanguage = new Map(codes.map((code) => [data[code].tag.split('-')[0].toLowerCase(), code]));

  function normalize(value) {
    if (typeof value !== 'string') return 'en';
    const [language, scriptOrRegion] = value.trim().toLowerCase().split(/[-_]/);
    if (language === 'zh') {
      if (['hant', 'hk', 'tw', 'mo'].includes(scriptOrRegion)) return 'zh_HK';
      if (!scriptOrRegion || ['hans', 'cn', 'sg'].includes(scriptOrRegion)) return 'zh_CN';
      return 'en';
    }
    return byLanguage.get(language) ?? 'en';
  }

  function guideLanguage(value) {
    return normalize(value);
  }

  // SDK openUrl accepts a bare local path. Keep both choices even without a query string.
  function guideFile(language, region) {
    return 'token-' + guideLanguage(language) + '-' + (region === 'cn' ? 'cn' : 'international') + '.html';
  }

  return { codes, data, normalize, guideLanguage, guideFile };
})();

if (typeof module === 'object') module.exports = localeApi;
else globalThis.bambuLocales = localeApi;
