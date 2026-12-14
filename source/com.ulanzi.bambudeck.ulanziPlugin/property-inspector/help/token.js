'use strict';

const locale = globalThis.bambuLocales;

// Fixed paths take precedence over host-added parameters. Support legacy token.html links too.
const { language, region: accountRegion } = document.documentElement.dataset;
const parameters = new URLSearchParams(location.search);
const region = document.getElementById('region');
const selector = document.getElementById('language');
for (const code of locale.codes) selector.add(new Option(locale.data[code].name, code));
selector.value = locale.guideLanguage(language || parameters.get('language'));
selector.addEventListener('change', updatePage);
const makerworld = document.getElementById('makerworld');
const translations = [
  ...[...document.querySelectorAll('[data-copy]')].map((element) => [element, 'copy', null]),
  ...[...document.querySelectorAll('[data-aria]')].map((element) => [element, 'aria', 'aria-label'])
];

function updatePage() {
  const { guide, tag } = locale.data[locale.normalize(selector.value)];
  document.documentElement.lang = tag;
  document.title = guide.title + ' · Bambu Deck';
  for (const [element, key, attribute] of translations) {
    const value = guide[element.dataset[key]];
    if (attribute) element.setAttribute(attribute, value);
    else element.textContent = value;
  }
  const domain = region.value === 'international' ? 'makerworld.com' : 'makerworld.com.cn';
  makerworld.href = `https://${domain}/`;
  makerworld.textContent = guide.openSite.replace('{domain}', domain);
  document.getElementById('site-example').textContent = domain;
}

region.value = (accountRegion || parameters.get('region')) === 'cn' ? 'cn' : 'international';
region.addEventListener('change', updatePage);
updatePage();
