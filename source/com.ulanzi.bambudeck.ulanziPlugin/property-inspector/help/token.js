'use strict';

const locale = globalThis.bambuLocales;

const parameters = new URLSearchParams(location.search);
const region = document.getElementById('region');
const { guide, tag } = locale.data[locale.normalize(parameters.get('language'))];
const makerworld = document.getElementById('makerworld');
const translations = [
  ...[...document.querySelectorAll('[data-copy]')].map((element) => [element, 'copy', null]),
  ...[...document.querySelectorAll('[data-alt]')].map((element) => [element, 'alt', 'alt']),
  ...[...document.querySelectorAll('[data-aria]')].map((element) => [element, 'aria', 'aria-label'])
];

function updatePage() {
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

region.value = parameters.get('region') === 'international' ? 'international' : 'cn';
region.addEventListener('change', updatePage);
updatePage();
