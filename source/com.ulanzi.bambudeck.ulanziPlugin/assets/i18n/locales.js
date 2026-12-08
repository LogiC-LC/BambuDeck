'use strict';

const localeApi = (() => {
  const data = typeof module === 'object' ? require('./copy.js') : globalThis.bambuCopy;
  const codes = Object.keys(data);
  const byLanguage = new Map(codes.map((code) => [data[code].tag.split('-')[0].toLowerCase(), code]));

  function normalize(value, fallback = 'zh_CN') {
    return typeof value === 'string'
      ? byLanguage.get(value.trim().toLowerCase().split(/[-_]/, 1)[0]) ?? fallback
      : fallback;
  }

  return { codes, data, normalize };
})();

if (typeof module === 'object') module.exports = localeApi;
else globalThis.bambuLocales = localeApi;
