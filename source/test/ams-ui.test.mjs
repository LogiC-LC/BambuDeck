import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PrinterState } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/state.js';
import { LanPrinterSession } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/session.js';
import { Controller } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/controller.js';
import { displayModel, renderKey } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/render.js';
import { amsOverviewPageCount } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/ams/display.js';
import { uuid } from '../com.ulanzi.bambudeck.ulanziPlugin/plugin/host.js';
import localeApi from '../com.ulanzi.bambudeck.ulanziPlugin/assets/i18n/locales.js';
import { fakeMqtt, flush, printer } from './helpers.mjs';

const viewOf = (print, extra = {}) => {
  const state = new PrinterState('SIMULATOR001');
  state.merge({ print }, 1000, 1000);
  return { ...state.snapshot(), link: 'online', freshness: 'live', printerName: 'X1C', ...extra };
};

const swatchHeights = (svg) => [...svg.matchAll(/<rect [^>]*width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)"/g)]
  .map(([, w, h]) => ({ w: Number(w), h: Number(h) }))
  .filter(({ w, h }) => w < 150 && h > 10);

test('Scheme A (amsOverview) adapts layout from 1 to 4+ AMS units and enlarges single AMS', () => {
  const makeUnit = (id, colors) => ({
    id: String(id),
    home_flag: '128',
    tray: colors.map((color, idx) => color === 'empty'
      ? { id: String(idx), state: 0, tray_type: '' }
      : color === 'unknown'
        ? { id: String(idx), state: 1, tray_type: '', cols: ['888888FF'] }
        : { id: String(idx), state: 9, tray_type: 'PLA', tray_color: `${color}FF`, remain: 50 + idx * 10 })
  });

  // 1 AMS: must fill canvas with enlarged swatches, NOT 4-row tiny size
  const oneView = viewOf({
    ams: { tray_now: '1', ams: [makeUnit(0, ['C7CACD', '16181A', 'F6B221', 'EA5823'])] },
    extruder: { state: 0, info: [{ id: 0, snow: 1 }] }
  });
  const oneModel = displayModel('amsOverview', oneView, 'zh_CN');
  const oneSvg = renderKey('amsOverview', oneModel, 'zh_CN');
  assert.equal(oneModel.kind, 'amsOverview');
  assert.equal(oneModel.rows.length, 1);
  assert.match(oneSvg, /width="196" height="196"/);
  assert.match(oneSvg, /fill="#141819"/);
  assert.match(oneSvg, /stroke="#39E75F"/);
  assert.match(oneSvg, />AMS A</);
  assert.doesNotMatch(oneSvg, /AMS 耗材总览|0:0|0:1/);

  // 2 AMS
  const twoView = viewOf({
    ams: {
      tray_now: '1',
      ams: [
        makeUnit(0, ['C7CACD', '16181A', 'F6B221', 'EA5823']),
        makeUnit(1, ['E67324', 'FFFFFF', 'empty', 'empty'])
      ]
    },
    extruder: { state: 0, info: [{ id: 0, snow: 1 }] }
  });
  const twoSvg = renderKey('amsOverview', displayModel('amsOverview', twoView, 'zh_CN'), 'zh_CN');
  assert.match(twoSvg, />A</);
  assert.match(twoSvg, />B</);
  assert.match(twoSvg, /fill="#303438"/);

  // 3 AMS
  const threeView = viewOf({
    ams: {
      ams: [
        makeUnit(0, ['C7CACD', '16181A', 'F6B221', 'EA5823']),
        makeUnit(1, ['E67324', 'FFFFFF', 'empty', 'empty']),
        makeUnit(2, ['unknown', 'E85B2A', 'EC8429', 'F9BF1B'])
      ]
    },
    extruder: { state: 0, info: [{ id: 0, snow: 1 }] }
  });
  const threeSvg = renderKey('amsOverview', displayModel('amsOverview', threeView, 'zh_CN'), 'zh_CN');
  assert.match(threeSvg, /id="ams-unk"/);
  assert.match(threeSvg, /url\(#ams-unk\)/);

  // 4 AMS
  const fourView = viewOf({
    ams: {
      ams: [
        makeUnit(0, ['C7CACD', '16181A', 'F6B221', 'EA5823']),
        makeUnit(1, ['E67324', 'FFFFFF', 'empty', 'empty']),
        makeUnit(2, ['unknown', 'E85B2A', 'EC8429', 'F9BF1B']),
        makeUnit(3, ['empty', 'unknown', 'F2F4F6', 'empty'])
      ]
    },
    extruder: { state: 0, info: [{ id: 0, snow: 1 }] }
  });
  const fourSvg = renderKey('amsOverview', displayModel('amsOverview', fourView, 'zh_CN'), 'zh_CN');
  assert.match(fourSvg, />A</);
  assert.match(fourSvg, />B</);
  assert.match(fourSvg, />C</);
  assert.match(fourSvg, />D</);

  const maxOneH = Math.max(...swatchHeights(oneSvg).map((r) => r.h));
  const maxTwoH = Math.max(...swatchHeights(twoSvg).map((r) => r.h));
  const maxThreeH = Math.max(...swatchHeights(threeSvg).map((r) => r.h));
  const maxFourH = Math.max(...swatchHeights(fourSvg).map((r) => r.h));
  assert.ok(maxOneH > maxTwoH && maxTwoH > maxThreeH && maxThreeH > maxFourH,
    `Expected strictly decreasing adaptive swatch height: 1=${maxOneH}, 2=${maxTwoH}, 3=${maxThreeH}, 4=${maxFourH}`);
  assert.ok(maxOneH >= 90, `Single AMS swatch height should utilize canvas space, got ${maxOneH}`);

  // 5+ AMS (4 standard + 1 AMS HT) paginates cleanly without losing any unit
  const fiveView = viewOf({
    ams: {
      ams: [
        makeUnit(0, ['C7CACD', '16181A', 'F6B221', 'EA5823']),
        makeUnit(1, ['E67324', 'FFFFFF', 'empty', 'empty']),
        makeUnit(2, ['unknown', 'E85B2A', 'EC8429', 'F9BF1B']),
        makeUnit(3, ['empty', 'unknown', 'F2F4F6', 'empty']),
        { id: '128', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'ASA', tray_color: '3D8DF2FF', remain: 84 }] }
      ]
    }
  });
  assert.equal(amsOverviewPageCount(fiveView.ams), 2);
  const page0 = displayModel('amsOverview', fiveView, 'zh_CN', 0, { page: 0 });
  const page1 = displayModel('amsOverview', fiveView, 'zh_CN', 0, { page: 1 });
  assert.equal(page0.pages, 2);
  assert.equal(page0.rows.length, 4);
  assert.equal(page1.rows.length, 1);
  assert.equal(page1.rows[0].label, 'AMS HT');
  assert.equal(page1.rows[0].trays.length, 1);
  assert.ok(Buffer.byteLength(renderKey('amsOverview', page0, 'zh_CN')) < 4096);
});

test('AMS Lite, AMS HT, External Spool, empty slots, black/white filament, and unknown remain render accurately without fabricating trays', () => {
  // AMS Lite (4 slots, no humidity/temp)
  const liteView = viewOf({
    ams: {
      tray_now: '2',
      ams: [{
        id: '0',
        tray: [
          { id: '0', state: 9, tray_type: 'PLA', tray_color: '000000FF', remain: 0 },
          { id: '1', state: 9, tray_type: 'PLA', tray_color: 'FFFFFFFF', remain: 0 },
          { id: '2', state: 9, tray_type: 'PETG', tray_color: '2E8B57FF', remain: 0 },
          { id: '3', state: 0, tray_type: '' }
        ]
      }]
    }
  });
  const liteCurModel = displayModel('amsCurrent', liteView, 'zh_CN');
  const liteCurSvg = renderKey('amsCurrent', liteCurModel, 'zh_CN');
  assert.equal(liteCurModel.unitName, 'AMS A');
  assert.equal(liteCurModel.trays.length, 4);
  assert.equal(liteCurModel.slotLabel, '03 · PETG');
  assert.equal(liteCurModel.remainLabel, '--');
  assert.match(liteCurSvg, /03 · PETG/);
  assert.match(liteCurSvg, />--</);
  // Black filament has glossy sheen & light rim; white has crisp rim; empty has #303438 fill and recessed dash
  assert.match(liteCurSvg, /fill="#000000" stroke="#808A92"/);
  assert.match(liteCurSvg, /fill-opacity="0\.18"/);
  assert.match(liteCurSvg, /fill="#FFFFFF" stroke="#AEB6BE"/);
  assert.match(liteCurSvg, /fill="#303438"/);
  assert.match(liteCurSvg, /stroke="#596169"/);

  // AMS HT (single slot — MUST NOT fabricate 3 extra slots!)
  const htView = viewOf({
    ams: {
      tray_now: '128',
      ams: [{ id: '128', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'PAHT-CF', tray_color: '181A1CFF', remain: 73 }] }]
    },
    extruder: { state: 0, info: [{ id: 0, snow: 128 << 8 }] }
  });
  const htOverview = displayModel('amsOverview', htView, 'zh_CN');
  const htCurrent = displayModel('amsCurrent', htView, 'zh_CN');
  assert.equal(htOverview.rows.length, 1);
  assert.equal(htOverview.rows[0].label, 'AMS HT');
  assert.equal(htOverview.rows[0].trays.length, 1);
  assert.equal(htCurrent.unitName, 'AMS HT');
  assert.equal(htCurrent.trays.length, 1);
  assert.equal(htCurrent.slotLabel, '01 · PAHT-CF');
  assert.equal(htCurrent.remainLabel, '73%');

  // Standalone External Spool — MUST NOT be identified as AMS A!
  const extOnlyView = viewOf({
    vt_tray: { id: '254', tray_type: 'TPU', tray_color: 'E7B93CFF', remain: 0 },
    ams: { tray_now: '254', ams: [] }
  });
  const extOverview = displayModel('amsOverview', extOnlyView, 'zh_CN');
  const extOverviewSvg = renderKey('amsOverview', extOverview, 'zh_CN');
  const extCurrent = displayModel('amsCurrent', extOnlyView, 'zh_CN');
  const extCurrentSvg = renderKey('amsCurrent', extCurrent, 'zh_CN');
  assert.equal(extOverview.rows.length, 1);
  assert.equal(extOverview.rows[0].kind, 'external');
  assert.equal(extOverview.rows[0].trays.length, 1);
  assert.doesNotMatch(extOverviewSvg, /AMS A|AMS 0/);
  assert.match(extOverviewSvg, /外置料架/);
  assert.equal(extCurrent.isExternal, true);
  assert.equal(extCurrent.trays.length, 1);
  assert.equal(extCurrent.remainLabel, '--');
  assert.match(extCurrentSvg, /外置料架/);
  assert.match(extCurrentSvg, /外 · TPU/);
  assert.doesNotMatch(extCurrentSvg, /AMS A|254/);

  // 1 AMS + External Spool: External stays separated and is NEVER labeled AMS B
  const mixView = viewOf({
    ams: {
      ams: [{
        id: '0', home_flag: '128',
        tray: [
          { id: '0', state: 9, tray_type: 'PLA', tray_color: 'FF5533FF', remain: 60 },
          { id: '1', state: 9, tray_type: 'PLA', tray_color: '121212FF', remain: 40 },
          { id: '2', state: 0, tray_type: '' },
          { id: '3', state: 0, tray_type: '' }
        ]
      }]
    },
    vt_tray: { id: '254', tray_type: 'TPU', tray_color: '44AAEEFF', remain: 0 },
    extruder: { state: 0, info: [{ id: 0, snow: 1 }] }
  });
  const mixOverview = displayModel('amsOverview', mixView, 'en');
  const mixSvg = renderKey('amsOverview', mixOverview, 'en');
  assert.equal(mixOverview.rows.length, 2);
  assert.equal(mixOverview.rows[0].label, 'AMS A');
  assert.equal(mixOverview.rows[1].kind, 'external');
  assert.equal(mixOverview.rows[1].shortLabel, 'EXT');
  assert.match(mixSvg, />EXT</);
  assert.doesNotMatch(mixSvg, /AMS B/);
});

test('Scheme B (amsCurrent) automatically switches active AMS unit during multi-color print swaps', () => {
  const state = new PrinterState('SIMULATOR001');
  state.merge({
    print: {
      ams: {
        home_flag: '128',
        ams: [
          {
            id: '0', home_flag: '128',
            tray: [
              { id: '0', state: 9, tray_type: 'PLA', tray_color: 'C7CACDFF', remain: 80 },
              { id: '1', state: 9, tray_type: 'PLA', tray_color: '1C1E20FF', remain: 52 },
              { id: '2', state: 9, tray_type: 'PLA', tray_color: 'F9B922FF', remain: 45 },
              { id: '3', state: 9, tray_type: 'PLA', tray_color: 'EC5A27FF', remain: 30 }
            ]
          },
          {
            id: '1', home_flag: '128',
            tray: [
              { id: '0', state: 9, tray_type: 'PETG', tray_color: 'E77322FF', remain: 91 },
              { id: '1', state: 9, tray_type: 'PETG', tray_color: 'F5F5F5FF', remain: 0 },
              { id: '2', state: 0, tray_type: '' },
              { id: '3', state: 0, tray_type: '' }
            ]
          }
        ]
      },
      vt_tray: { id: '254', tray_type: 'TPU', tray_color: '55CCAAFF', remain: 0 },
      extruder: { state: 0, info: [{ id: 0, snow: (0 << 8) | 1 }] }
    }
  }, 1000, 1000);

  // Start on AMS A slot 2 (black PLA 52%)
  let view = { ...state.snapshot(), link: 'online', freshness: 'live' };
  let cur = displayModel('amsCurrent', view, 'zh_CN');
  assert.equal(cur.unitName, 'AMS A');
  assert.equal(cur.slotLabel, '02 · PLA');
  assert.equal(cur.remainLabel, '52%');
  assert.equal(cur.trays[1].current, true);

  // Swap to AMS B slot 1 (orange PETG 91%)
  state.merge({ print: { extruder: { info: [{ id: 0, snow: (1 << 8) | 0 }] } } }, 2000, 2000);
  view = { ...state.snapshot(), link: 'online', freshness: 'live' };
  cur = displayModel('amsCurrent', view, 'zh_CN');
  assert.equal(cur.unitName, 'AMS B');
  assert.equal(cur.slotLabel, '01 · PETG');
  assert.equal(cur.remainLabel, '91%');
  assert.equal(cur.trays[0].current, true);
  assert.equal(cur.trays[1].current, false);

  // Swap to AMS B slot 2 (white PETG unknown remain)
  state.merge({ print: { extruder: { info: [{ id: 0, snow: (1 << 8) | 1 }] } } }, 3000, 3000);
  view = { ...state.snapshot(), link: 'online', freshness: 'live' };
  cur = displayModel('amsCurrent', view, 'zh_CN');
  assert.equal(cur.unitName, 'AMS B');
  assert.equal(cur.slotLabel, '02 · PETG');
  assert.equal(cur.remainLabel, '--');

  // Swap to External Spool
  state.merge({ print: { extruder: { info: [{ id: 0, snow: (254 << 8) | 254 }] } } }, 4000, 4000);
  view = { ...state.snapshot(), link: 'online', freshness: 'live' };
  cur = displayModel('amsCurrent', view, 'zh_CN');
  assert.equal(cur.isExternal, true);
  assert.equal(cur.unitName, '外置料架');
  assert.equal(cur.trays.length, 1);
  assert.equal(cur.slotLabel, '外 · TPU');
});

class MockHost extends EventEmitter {
  frames = new Map();
  setBaseDataIcon(context, image) {
    this.frames.set(context.actionid, Buffer.from(image.split(',')[1], 'base64').toString());
    return true;
  }
  send() { return true; }
  sendToPropertyInspector() {}
}

test('Multi-printer switch, key pagination, and stale auto-recovery work cleanly on Scheme A & B', async (t) => {
  const mock = fakeMqtt();
  const host = new MockHost();
  const p1 = printer({ id: 'p1', serial: 'SIM001', name: 'X1C-A' });
  const p2 = printer({ id: 'p2', serial: 'SIM002', name: 'H2D-B' });
  const store = {
    settings: { mode: 'lan', printers: [p1, p2], lanActiveId: 'p1', refreshMs: 1000 },
    save(next) { this.settings = next; }
  };
  const controller = new Controller(host, { store, language: 'zh_CN', sessionFactory: (cfg) => new LanPrinterSession(cfg, mock) });
  t.after(() => controller.stop());

  const add = (id, action, settings) => {
    const ctx = { uuid: `${uuid}.${action}`, key: `${id}_0`, actionid: id };
    controller.receive({ cmd: 'add', ...ctx, settings });
    return ctx;
  };
  const overview = add('ov', 'amsOverview');
  const current = add('cur', 'amsCurrent');
  const pinnedCur = add('pin', 'amsCurrent', { printerId: 'p1' });
  const nextBtn = add('nx', 'printerNext');

  mock.clients.forEach((c) => c.online());
  const p1Frame = {
    print: {
      ams: {
        ams: [{
          id: '0', home_flag: '128',
          tray: [
            { id: '0', state: 9, tray_type: 'PLA', tray_color: 'FF2200FF', remain: 88 },
            { id: '1', state: 0, tray_type: '' },
            { id: '2', state: 0, tray_type: '' },
            { id: '3', state: 0, tray_type: '' }
          ]
        }]
      },
      extruder: { state: 0, info: [{ id: 0, snow: 0 }] }
    }
  };
  const p2Frame = {
    print: {
      ams: {
        ams: [
          { id: '0', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'ABS', tray_color: '2255FFFF', remain: 65 }] },
          { id: '1', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'PETG', tray_color: '22CC66FF', remain: 44 }] },
          { id: '2', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'PLA', tray_color: 'FFFFFFAA', remain: 70 }] },
          { id: '3', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'PLA', tray_color: '111111FF', remain: 30 }] },
          { id: '128', home_flag: '128', tray: [{ id: '0', state: 9, tray_type: 'ASA', tray_color: 'FFAA00FF', remain: 51 }] }
        ]
      },
      extruder: { state: 0, info: [{ id: 0, snow: (128 << 8) | 0 }] }
    }
  };
  mock.clients[0].message(p1Frame);
  mock.clients[1].message(p2Frame);
  await flush();
  controller.paint();

  // Initially on Printer 1
  assert.match(host.frames.get('cur'), /01 · PLA/);
  assert.match(host.frames.get('cur'), /88%/);
  assert.match(host.frames.get('ov'), /AMS A/);

  // Switch active printer to Printer 2 -> global Scheme A & B switch, pinned stays on Printer 1!
  controller.receive({ cmd: 'run', ...nextBtn });
  assert.match(host.frames.get('cur'), /AMS HT/);
  assert.match(host.frames.get('cur'), /01 · ASA/);
  assert.match(host.frames.get('cur'), /51%/);
  assert.match(host.frames.get('pin'), /01 · PLA/);
  assert.match(host.frames.get('ov'), />D</);

  // Press amsOverview key -> paginates to page 2 showing AMS HT!
  controller.receive({ cmd: 'run', ...overview });
  assert.match(host.frames.get('ov'), /AMS HT/);

  // Simulate stale on Printer 2 (60s silence with broker pingresp) -> stale indicator appears on Scheme A & B
  for (let i = 0; i < 6; i++) {
    mock.clock.advance(10000);
    mock.clients[1].emit('packetreceive', { cmd: 'pingresp' });
  }
  await flush();
  controller.paint();
  assert.match(host.frames.get('ov'), /数据陈旧/);
  assert.match(host.frames.get('cur'), /数据陈旧/);

  // Automatic stale recovery when identical frame arrives -> stale indicator immediately clears
  mock.clients[1].message(p2Frame);
  await flush();
  assert.doesNotMatch(host.frames.get('ov'), /数据陈旧/);
  assert.doesNotMatch(host.frames.get('cur'), /数据陈旧/);
  assert.match(host.frames.get('cur'), /01 · ASA/);
});

test('Scheme A and B render cleanly across all supported languages within byte budget', () => {
  const sample = viewOf({
    ams: {
      ams: [{
        id: '0', home_flag: '128',
        tray: [
          { id: '0', state: 9, tray_type: 'PLA', tray_color: '1A1A1AFF', remain: 52 },
          { id: '1', state: 9, tray_type: 'PETG', tray_color: 'FFFFFFFF', remain: 0 },
          { id: '2', state: 0, tray_type: '' },
          { id: '3', state: 1, tray_type: '' }
        ]
      }]
    },
    vt_tray: { id: '254', tray_type: 'TPU', tray_color: 'E7B93CFF', remain: 0 },
    extruder: { state: 0, info: [{ id: 0, snow: (254 << 8) | 254 }] }
  });
  for (const code of localeApi.codes) {
    const ov = renderKey('amsOverview', displayModel('amsOverview', sample, code), code);
    const cur = renderKey('amsCurrent', displayModel('amsCurrent', sample, code), code);
    assert.ok(Buffer.byteLength(ov) < 4096, `amsOverview too large for ${code}`);
    assert.ok(Buffer.byteLength(cur) < 4096, `amsCurrent too large for ${code}`);
    assert.match(ov, /width="196" height="196"/);
    assert.match(cur, /width="196" height="196"/);
  }
});
