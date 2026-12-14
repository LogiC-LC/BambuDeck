import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import locale from '../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js';
import { actions, displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';

const read = path => readFileSync(new URL('../com.ulanzi.bambudeck.ulanziPlugin/' + path, import.meta.url), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const codes = ['zh_CN', 'zh_HK', 'en', 'de_DE', 'es_ES', 'ja_JP', 'ko_KR', 'pt_PT'];
const english = ['Print Progress', 'Time Remaining', 'Estimated Finish Time', 'Nozzle Temperature',
  'Bed Temperature', 'Chamber Temperature', 'Print Layers', 'Part Fan Speed', 'Print Status',
  'Printer Online', 'Current Job', 'Connection / Reconnect', 'AMS Overview', 'AMS Slot', 'Active Filament',
  'AMS Climate', 'AMS Drying', 'Previous Printer', 'Next Printer', 'Select Printer', 'Current Printer'];

test('English defaults cover native host fallback without modifying user titles', () => {
  assert.deepEqual(locale.codes.slice().sort(), codes.slice().sort());
  assert.equal(manifest.Description, 'Real-time Bambu Lab printer monitoring via LAN and cloud.');
  assert.deepEqual(manifest.Actions.map(a => a.Name), english);
  assert.doesNotMatch(JSON.stringify([manifest, locale.data.en]), /\p{Script=Han}/u);
  for (const [i, action] of manifest.Actions.entries()) {
    assert.equal(action.States[0].Name, english[i]);
    assert.equal(action.Tooltip, locale.data.en.tooltips[i]);
    assert.equal(action.States[0].Title, undefined);
  }
  assert.match(renderKey('online', displayModel('online', { link: 'offline' })), /xml:lang="en".*Offline/);
});

test('Studio aliases, Chinese scripts and unknown languages', () => {
  for (const code of ['en', 'en-US', 'en-GB', 'EN_us', 'fr-FR', 'zh-ZZ', '', undefined, null]) {
    assert.equal(locale.normalize(code), 'en');
  }
  for (const code of ['zh', 'zh_CN', 'zh-SG', 'zh-Hans-HK']) assert.equal(locale.normalize(code), 'zh_CN');
  for (const code of ['zh_HK', 'zh-TW', 'zh-MO', 'zh-Hant-CN']) assert.equal(locale.normalize(code), 'zh_HK');
});

for (const code of codes) test(code + ' SDK catalogue, inspector, states and local guide', () => {
  const source = JSON.parse(read('../i18n/' + code + '.json'));
  assert.deepEqual(source, locale.data[code]);
  const catalogue = JSON.parse(read(code + '.json'));
  assert.equal(catalogue.Name, 'Bambu Deck');
  assert.equal(catalogue.Description, source.description);
  assert.equal(catalogue.Actions.length, 21);
  for (const [i, action] of catalogue.Actions.entries()) {
    assert.equal(action.UUID, manifest.Actions[i].UUID);
    assert.equal(action.UUID, manifest.UUID + '.' + actions[i]);
    assert.equal(action.Name, source.catalogue[i]);
    assert.equal(action.States[0].Name, action.Name);
    assert.equal(action.Tooltip, source.tooltips[i]);
    assert.ok(source.keys[actions[i]]);
  }
  for (const section of ['inspector', 'keys', 'guide', 'tooltips', 'catalogue']) {
    assert.deepEqual(Object.keys(source[section]).sort(), Object.keys(locale.data.en[section]).sort());
    assert.ok(Object.values(source[section]).every(s => s.trim()));
  }
  for (const [, name] of read('property-inspector/inspector.html').matchAll(/data-string="(\w+)"/g)) {
    assert.ok(source.inspector[name], name);
  }
  const lang = code;
  for (const region of ['international', 'cn']) {
    const file = locale.guideFile(code, region);
    assert.equal(file, 'token-' + lang + '-' + region + '.html');
    const html = read('property-inspector/help/' + file);
    assert.ok(html.includes('<h1 data-copy="title">' + locale.data[lang].guide.title + '</h1>'));
    assert.ok(html.includes('href="https://makerworld.com' + (region === 'cn' ? '.cn' : '') + '/"'));
    assert.doesNotMatch(html, /{{|devtools-toolbar.png/);
    if (lang === 'en') assert.doesNotMatch(html, /\p{Script=Han}/u);
  }
});
