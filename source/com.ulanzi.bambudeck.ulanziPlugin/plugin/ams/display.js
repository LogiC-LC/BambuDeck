const rowsPerPage = 4;

function location(unit, tray, t) {
  return unit === null ? `${t.external} · ${tray}` : `AMS ${unit} · #${tray}`;
}

function sameTray(current, unit, tray, firstExternal) {
  if (unit !== null) return current?.kind === 'tray' && current.unit === unit && current.tray === tray;
  return current?.kind === 'external' && (current.source === 'loaded' ? tray === firstExternal : tray === current.tray);
}

function unitLabels(id, units) {
  if (id >= 0 && id <= 7) {
    const letter = String.fromCharCode(65 + id);
    return { full: `AMS ${letter}`, short: letter, isStandard: true };
  }
  if (id >= 128 && id <= 135) {
    const htCount = units.filter((item) => item.id >= 128 && item.id <= 135).length;
    if (htCount <= 1) return { full: 'AMS HT', short: 'HT', isStandard: false };
    const index = id - 128;
    const letter = String.fromCharCode(65 + index);
    return { full: `AMS HT-${letter}`, short: `HT${index + 1}`, isStandard: false };
  }
  return { full: `AMS ${id}`, short: String(id), isStandard: false };
}

function swatchState(tray) {
  if (!tray || !tray.present || tray.status === 'empty') {
    return { state: 'empty', color: null };
  }
  if (tray.status === 'unknown-type' || tray.stable === false || !tray.color) {
    return { state: 'unknown', color: null };
  }
  return { state: 'loaded', color: tray.color };
}

function chunkList(items, size = 4) {
  const result = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

function buildOverviewRows(ams, t = { external: 'External spool', externalShort: 'EXT' }) {
  const { units = [], external = [], current } = ams ?? {};
  const firstExternal = external.find(({ tray }) => tray === 254)?.tray ?? external[0]?.tray;
  const rows = [];

  for (const unit of units) {
    if (!unit.trays?.length) continue;
    const names = unitLabels(unit.id, units);
    const chunks = chunkList(unit.trays, 4);
    chunks.forEach((trays, chunkIndex) => {
      rows.push({
        kind: 'ams',
        unitId: unit.id,
        label: chunkIndex === 0 ? names.full : `${names.full} (${chunkIndex + 1})`,
        shortLabel: chunkIndex === 0 ? names.short : `${names.short}·${chunkIndex + 1}`,
        stackedPrefix: chunkIndex === 0 && names.isStandard ? 'AMS' : '',
        trays: trays.map((item) => ({
          tray: item.tray,
          ...swatchState(item),
          type: item.type || '',
          current: sameTray(current, unit.id, item.tray, firstExternal)
        }))
      });
    });
  }

  const visibleExternal = units.length === 0
    ? external
    : external.filter((item) => item.present || sameTray(current, null, item.tray, firstExternal));

  if (visibleExternal.length > 0) {
    const chunks = chunkList(visibleExternal, 4);
    chunks.forEach((trays, chunkIndex) => {
      rows.push({
        kind: 'external',
        unitId: null,
        label: chunkIndex === 0 ? t.external : `${t.external} (${chunkIndex + 1})`,
        shortLabel: chunkIndex === 0 ? t.externalShort : `${t.externalShort}${chunkIndex + 1}`,
        stackedPrefix: '',
        trays: trays.map((item) => ({
          tray: item.tray,
          ...swatchState(item),
          type: item.type || '',
          current: sameTray(current, null, item.tray, firstExternal)
        }))
      });
    });
  }

  return rows;
}

export function amsOverviewPageCount(ams) {
  const rows = buildOverviewRows(ams);
  return Math.max(1, Math.ceil(rows.length / rowsPerPage));
}

function trayModel(tray, caption, t, footer, current) {
  if (!tray) return { value: '--', secondary: caption, footer };
  const usage = current ? (current.source === 'feed' ? t.feeding : t.inPath)
    : tray.stable === false && tray.present ? t.unstable : tray.status === 'loaded' ? '' : t[tray.status];
  return {
    kind: 'filament', value: tray.type || t[tray.status], swatch: tray.color, caption,
    secondary: tray.present ? (tray.remain === null ? t['unknown-remain'] : `${tray.remain}%`) : '',
    footer: footer || usage
  };
}

function currentAmsModel(ams, t, footer) {
  const { units = [], external = [], current } = ams ?? {};
  const firstExternal = external.find(({ tray }) => tray === 254)?.tray ?? external[0]?.tray;

  if (current?.kind === 'tray') {
    const activeUnit = units.find(({ id }) => id === current.unit);
    const names = unitLabels(current.unit, units);
    const slotCode = String(current.tray + 1).padStart(2, '0');
    if (activeUnit && activeUnit.trays.length > 0) {
      const idx = activeUnit.trays.findIndex(({ tray }) => tray === current.tray);
      const activeTray = idx >= 0 ? activeUnit.trays[idx] : null;
      const slice = activeUnit.trays.length <= 4
        ? activeUnit.trays
        : activeUnit.trays.slice(Math.floor(Math.max(0, idx) / 4) * 4, Math.floor(Math.max(0, idx) / 4) * 4 + 4);
      const typeText = activeTray?.type || (activeTray?.status === 'empty' ? t.empty : '--');
      const remainKnown = Boolean(activeTray?.present && activeTray.remain != null);
      return {
        kind: 'amsCurrent',
        isExternal: false,
        hasActive: true,
        unitName: names.full,
        trays: slice.map((item) => ({
          tray: item.tray,
          ...swatchState(item),
          current: item.tray === current.tray
        })),
        slotLabel: `${slotCode} · ${typeText}`,
        remainLabel: remainKnown ? `${activeTray.remain}%` : '--',
        remainKnown,
        footer
      };
    }
    return {
      kind: 'amsCurrent',
      isExternal: false,
      hasActive: true,
      unitName: names.full,
      trays: [{ tray: current.tray, state: 'unknown', color: null, current: true }],
      slotLabel: `${slotCode} · --`,
      remainLabel: '--',
      remainKnown: false,
      footer
    };
  }

  if (current?.kind === 'external') {
    const activeTray = external.find(({ tray }) => sameTray(current, null, tray, firstExternal)) ?? external[0] ?? null;
    const list = external.length > 0
      ? external.slice(0, 4)
      : [{ tray: current.tray ?? 254, present: true, status: 'unknown-type', color: null, type: '', remain: null }];
    const activeIdx = activeTray ? list.indexOf(activeTray) : 0;
    const prefix = list.length > 1 ? String(Math.max(0, activeIdx) + 1).padStart(2, '0') : t.externalShort;
    const typeText = activeTray?.type || (activeTray?.status === 'empty' ? t.empty : '--');
    const remainKnown = Boolean(activeTray?.present && activeTray.remain != null);
    return {
      kind: 'amsCurrent',
      isExternal: true,
      hasActive: true,
      unitName: t.external,
      trays: list.map((item) => ({
        tray: item.tray,
        ...swatchState(item),
        current: sameTray(current, null, item.tray, firstExternal) || item === activeTray
      })),
      slotLabel: `${prefix} · ${typeText}`,
      remainLabel: remainKnown ? `${activeTray.remain}%` : '--',
      remainKnown,
      footer
    };
  }

  const fallbackUnit = units.find((item) => item.trays?.length > 0);
  if (fallbackUnit) {
    const names = unitLabels(fallbackUnit.id, units);
    return {
      kind: 'amsCurrent',
      isExternal: false,
      hasActive: false,
      unitName: names.full,
      trays: fallbackUnit.trays.slice(0, 4).map((item) => ({
        tray: item.tray,
        ...swatchState(item),
        current: false
      })),
      slotLabel: current ? t.noFeed : '--',
      remainLabel: '--',
      remainKnown: false,
      footer
    };
  }

  if (external.length > 0) {
    return {
      kind: 'amsCurrent',
      isExternal: true,
      hasActive: false,
      unitName: t.external,
      trays: external.slice(0, 4).map((item) => ({
        tray: item.tray,
        ...swatchState(item),
        current: false
      })),
      slotLabel: current ? t.noFeed : '--',
      remainLabel: '--',
      remainKnown: false,
      footer
    };
  }

  return {
    kind: 'amsCurrent',
    isExternal: false,
    hasActive: false,
    unitName: 'AMS',
    trays: [],
    slotLabel: current ? t.noFeed : '--',
    remainLabel: '--',
    remainKnown: false,
    footer
  };
}

export function amsModel(id, ams, options, t, footer) {
  const { units = [], external = [], current } = ams ?? {};
  const firstExternal = external.find(({ tray }) => tray === 254)?.tray ?? external[0]?.tray;
  const unit = options.unit == null ? units[0] : units.find(({ id }) => id === options.unit);

  if (id === 'amsOverview') {
    const rows = buildOverviewRows(ams, t);
    if (!rows.length) {
      return { kind: 'amsOverview', rows: [], page: 0, pages: 1, footer };
    }
    const pages = Math.ceil(rows.length / rowsPerPage);
    const page = ((options.page ?? 0) % pages + pages) % pages;
    return {
      kind: 'amsOverview',
      rows: rows.slice(page * rowsPerPage, (page + 1) * rowsPerPage),
      page,
      pages,
      footer
    };
  }

  if (id === 'amsSlot') {
    const trays = options.external ? external : unit?.trays ?? [];
    const target = options.tray == null ? (options.external ? firstExternal : trays[0]?.tray) : options.tray;
    const index = options.external ? null : unit?.id ?? options.unit ?? null;
    const tray = trays.find(({ tray }) => tray === target);
    return trayModel(tray, target == null || (index === null && !options.external) ? '' : location(index, target, t), t, footer,
      sameTray(current, index, target, firstExternal) ? current : null);
  }

  if (id === 'amsCurrent') {
    return currentAmsModel(ams, t, footer);
  }

  if (!unit) return { value: '--', footer };
  const zone = unit.zones.find(({ id }) => id === options.zone);
  const unknown = options.zone != null && !zone;
  const caption = zone || unknown ? `AMS ${unit.id} · ${t.zone} ${options.zone}` : `AMS ${unit.id}`;
  if (id === 'amsEnvironment') {
    const item = unknown ? {} : zone ?? (unit.temperature === null && unit.humidity === null && unit.level === null ? unit.zones[0] ?? unit : unit);
    const humidity = item.humidity != null ? `${Math.round(item.humidity)}% RH`
      : item.level != null ? `${t.humidityLevel} ${item.level}` : '-- RH';
    return {
      value: item.temperature == null ? '--' : String(Math.round(item.temperature)),
      unit: item.temperature == null ? '' : '°C', secondary: humidity, footer: footer || caption
    };
  }
  const item = unknown ? {} : zone ?? unit.zones.find(({ id, drying }) => id === 0 && drying !== null) ?? unit;
  const minutes = item.drying;
  return {
    value: minutes == null ? '--' : minutes === 0 ? t.dryIdle : minutes < 60 ? `${minutes}${t.minutes}`
      : `${Math.floor(minutes / 60)}${t.hours} ${minutes % 60}${t.minutes}`,
    secondary: minutes > 0 ? t.drying : '', footer: footer || caption
  };
}
