'use strict';

const locale = globalThis.bambuLocales;

const field = (id) => document.getElementById(id);
const form = field('printer');
const codeField = field('code');
function studioLanguage() {
  const value = new URLSearchParams(location.search).get('language');
  return value == null ? null : locale.normalize(value);
}
let language = studioLanguage() ?? 'en';
const mode = field('mode');
const region = field('cloud-region');
const method = field('cloud-method');
const tokenGuide = field('token-guide');
const devices = field('cloud-printer');
const result = field('result');
const lanDevices = field('lan-device');
const lanActive = field('lan-active');
const monitorCloud = field('cloud-monitor');
const controls = field('action-settings');
let local = [];
let action = '';
let ams = { units: [], external: [] };
let monitoredDevices = [];
let optionSignature = '';
let deliverySignature = '';
let amsSignature = '';
let statusTimer;
let cloud = { status: 'cloudSignedOut', printers: [] };
let publicKey;
let busy = true;
let available = false;
let forceLogin = false;
let loadingTimer;
let credentialTimer;
let savedCode = false;
let savedMode = 'lan';
let selected = '';
let resultKey = 'loading';
let resultDetail;
let retryUntil = 0;
let timer;

const t = (key) => locale.data[language].inspector[key] || '';
const isCloud = () => mode.value === 'cloud';
const isSignedIn = () => cloud.status === 'cloudSignedIn';

function translate() {
  document.documentElement.lang = locale.data[language].tag;
  for (const node of document.querySelectorAll('[data-string]')) node.textContent = t(node.dataset.string);
  field('code-hint').textContent = t(savedCode ? 'codeSaved' : 'codeHint');
  codeField.placeholder = savedCode ? '••••••••' : '';
  tokenGuide.href = './help/' + locale.guideFile(language, region.value);
  const statusKey = cloud.challenge ? 'cloudAwaitCode'
    : isSignedIn() && cloud.selected ? 'cloudAccountReady' : cloud.status;
  field('cloud-status').textContent = t(statusKey);
  field('cloud-status').dataset.tone = isSignedIn() ? 'ok'
    : ['cloudVault', 'cloudReauth', 'cloudMqttAuth'].includes(cloud.status) ? 'error' : '';
  field('cloud-start').textContent = t({ email: 'cloudSend', password: 'cloudSignIn', token: 'cloudUseToken' }[method.value]);
  field('cloud-code-label').textContent = t(cloud.challenge === 'totp' ? 'cloudTotp' : 'emailMethod');
  field('challenge-hint').textContent = t(cloud.challenge === 'totp' ? 'cloudTotpNeeded' : 'cloudEmailNeeded');
  if (devices.options.length) devices.options[0].textContent = t('cloudChoose');
  if (lanDevices.options.length) lanDevices.options[0].textContent = t('newPrinter');
  if (lanActive.options.length) lanActive.options[0].textContent = t('automatic');
  for (const id of ['ams-unit', 'ams-tray', 'ams-zone']) field(id).placeholder = t('automatic');
  const seconds = Math.ceil((retryUntil - Date.now()) / 1000);
  const reason = [t(resultDetail?.stage), resultDetail?.status ? `HTTP ${resultDetail.status}` : '',
    resultDetail?.net].filter(Boolean).join(' · ');
  result.textContent = t(resultKey) + (reason ? ` (${reason})` : '') +
    (seconds > 0 ? ` (${seconds} ${t('cloudWait')})` : '');
}

function feedback(key, tone = '', retryMs = 0, detail) {
  resultKey = key;
  resultDetail = detail;
  result.dataset.tone = tone;
  retryUntil = retryMs ? Date.now() + retryMs : 0;
  clearInterval(timer);
  if (retryMs) timer = setInterval(() => {
    translate();
    if (retryUntil <= Date.now()) clearInterval(timer);
  }, 1000);
  translate();
}

function pair(id, hidden) {
  field(id).hidden = hidden;
  document.querySelector(`label[for="${id}"]`).hidden = hidden;
}

function updateControls() {
  const cloudMode = isCloud();
  const lock = busy || !available || (cloudMode && cloud.status === 'cloudLoading');
  const challenge = Boolean(cloud.challenge);
  const pick = isSignedIn() && !forceLogin && !challenge;
  field('lan-panel').hidden = cloudMode;
  field('cloud-panel').hidden = !cloudMode;
  field('cloud-login-fields').hidden = pick || challenge;
  field('cloud-device-fields').hidden = !pick;
  field('cloud-cn-hint').hidden = region.value !== 'cn' || pick || challenge;
  field('cloud-challenge-fields').hidden = !challenge;
  field('cloud-account-fields').hidden = !cloud.hasAuthorization;
  field('cloud-keep').hidden = !forceLogin || !isSignedIn() || challenge;
  pair('cloud-email', method.value === 'token');
  pair('cloud-password', method.value !== 'password');
  pair('cloud-token', method.value !== 'token');
  tokenGuide.hidden = !cloudMode || pick || challenge || method.value !== 'token';
  for (const control of form.querySelectorAll('input,select,button')) control.disabled = lock;
  for (const control of field('lan-panel').querySelectorAll('input,select,button')) control.disabled = lock || cloudMode;
  field('lan-remove').disabled = lock || cloudMode || !lanDevices.value;
  for (const control of field('cloud-panel').querySelectorAll('input,select,button')) {
    control.disabled = lock || !cloudMode || Boolean(control.closest('[hidden]'));
  }
  region.disabled = lock || !cloudMode || challenge || pick;
  field('save').disabled = lock || (cloudMode && (!pick || !devices.value));
  field('test').disabled = lock;
  const nav = ['printerPrev', 'printerNext', 'printerCurrent'].includes(action);
  const target = action === 'printerSelect';
  const slot = action === 'amsSlot';
  const environment = ['amsEnvironment', 'amsDrying'].includes(action);
  controls.hidden = !action || nav;
  for (const control of controls.querySelectorAll('input,select,button')) control.disabled = lock;
  pair('action-printer', target);
  pair('action-target', !target);
  pair('ams-source', !slot);
  pair('ams-unit', !environment && (!slot || field('ams-source').value === 'external'));
  pair('ams-tray', !slot);
  pair('ams-zone', !environment);
}

function setBusy(value) {
  busy = value;
  updateControls();
  clearTimeout(loadingTimer);
  if (busy) {
    loadingTimer = setTimeout(() => {
      setBusy(false);
      feedback('noResponse', 'error');
    }, 90000);
  }
}

function setCloud(model, refreshRegion = false) {
  if (!model) return;
  clearTimeout(credentialTimer);
  if (model.status === 'cloudVault' && model.hasAuthorization && isCloud()) retry.hidden = false;
  else if (available) retry.hidden = true;
  if (model.status === 'cloudLoading') {
    credentialTimer = setTimeout(() => {
      if (available && cloud.status === 'cloudLoading') bootError('settingsTimeout');
    }, 30000);
  }
  cloud = model;
  if (refreshRegion || cloud.challenge) region.value = cloud.region || 'international';
  if (refreshRegion && region.value === 'cn' && !cloud.challenge && !isSignedIn()) method.value = 'token';
  const options = [new Option(t('cloudChoose'), '')];
  for (const device of cloud.printers || []) {
    const caption = device.model ? `${device.name} · ${device.model}` : device.name;
    options.push(new Option(caption, device.serial));
  }
  devices.replaceChildren(...options);
  const monitored = new Set(cloud.monitored ?? []);
  monitorCloud.replaceChildren(...(cloud.printers || []).map((device) => {
    const label = document.createElement('label');
    label.className = 'check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = device.serial;
    input.checked = monitored.has(device.serial);
    label.append(input, document.createTextNode(device.name || device.serial));
    return label;
  }));
  selected = cloud.selected || '';
  if (selected && options.some(({ value }) => value === selected)) devices.value = selected;
  else if (options.length === 2) devices.selectedIndex = 1;
  translate();
}

function showLan(id) {
  lanDevices.value = id ?? '';
  const printer = local.find((item) => item.id === id);
  field('name').value = printer?.name || '';
  field('ip').value = printer?.ip || '';
  field('serial').value = printer?.serial || '';
  field('lan-enabled').checked = printer?.enabled !== false;
  savedCode = Boolean(printer?.hasCode);
  codeField.value = '';
  translate();
  updateControls();
}

function setLan(printers, activeId, editingId) {
  local = printers ?? [];
  lanDevices.replaceChildren(new Option(t('newPrinter'), ''), ...local.map((p) => new Option(p.name || p.serial, p.id)));
  lanActive.replaceChildren(new Option(t('automatic'), ''),
    ...local.filter((p) => p.enabled !== false).map((p) => new Option(p.name || p.serial, p.id)));
  lanActive.value = activeId || '';
  showLan(editingId || activeId || local[0]?.id);
}

function selectable(id, current, fallback) {
  const select = field(id);
  const entries = monitoredDevices.filter((device) => device.enabled !== false);
  const options = [new Option(fallback, ''), ...entries.map((device) => new Option(device.name || device.serial, device.id))];
  if (current && !entries.some((device) => device.id === current)) options.push(new Option(current, current));
  select.replaceChildren(...options);
  select.value = current || '';
}

function amsSuggestions() {
  const unit = field('ams-unit').value === '' ? ams.units[0] : ams.units.find(({ id }) => id === field('ams-unit').valueAsNumber);
  const choices = {
    'known-units': ams.units.map(({ id }) => id),
    'known-trays': field('ams-source').value === 'external' ? ams.external : unit?.trays ?? [],
    'known-zones': unit?.zones ?? []
  };
  for (const [id, values] of Object.entries(choices)) field(id).replaceChildren(...values.map((value) => new Option(String(value))));
}

function deviceView(message) {
  field('printer-link').hidden = message.printerLink !== 'offline';
  action = message.action || action;
  monitoredDevices = message.devices || [];
  const delivery = monitoredDevices.map(({ name, serial, subscription, delivery, link, reasonCode }) => {
    if (!subscription) return '';
    const status = delivery === 'live' ? t('freshLive') : t(delivery) || t(link) || locale.data[language].keys[link];
    const code = reasonCode != null ? ` (${reasonCode})` : '';
    return [name || serial, t(subscription) + code, status].filter(Boolean).join(' · ');
  }).filter(Boolean);
  const newDelivery = JSON.stringify(delivery);
  if (newDelivery !== deliverySignature) {
    field('cloud-delivery').replaceChildren(...delivery.map((value) => {
      const item = document.createElement('li');
      item.textContent = value;
      return item;
    }));
    deliverySignature = newDelivery;
  }
  const newOptions = JSON.stringify([language, monitoredDevices.map(({ id, name, enabled }) => [id, name, enabled])]);
  const { options } = message;
  if (options || newOptions !== optionSignature) {
    selectable('action-printer', options ? options.printerId : field('action-printer').value, t('followActive'));
    selectable('action-target', options ? options.targetId : field('action-target').value, t('cloudChoose'));
    optionSignature = newOptions;
  }
  if (options) {
    field('ams-source').value = options.external ? 'external' : 'ams';
    for (const key of ['unit', 'tray', 'zone']) field(`ams-${key}`).value = options[key] ?? '';
  }
  if (message.ams) ams = message.ams;
  const newAms = JSON.stringify(ams);
  if (options || newAms !== amsSignature) {
    amsSuggestions();
    amsSignature = newAms;
  }
}

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function rsaKey() {
  return crypto.subtle.importKey('jwk', publicKey, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
}

async function encrypt(code) {
  const ciphertext = await crypto.subtle.encrypt('RSA-OAEP', await rsaKey(), new TextEncoder().encode(code));
  return b64(ciphertext);
}

async function seal(secret) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(secret));
  try {
    const [data, wrappedKey] = await Promise.all([
      crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain),
      crypto.subtle.exportKey('raw', key).then(async (bytes) => {
        try {
          return await crypto.subtle.encrypt('RSA-OAEP', await rsaKey(), bytes);
        } finally {
          new Uint8Array(bytes).fill(0);
        }
      })
    ]);
    return { data: b64(data), wrappedKey: b64(wrappedKey), iv: b64(iv) };
  } finally {
    plain.fill(0);
  }
}

async function sendCloud(type, params = {}, secret) {
  if (busy || !available) return;
  setBusy(true);
  feedback(type === 'cloud.select' ? 'saving' : 'cloudWorking');
  const payload = { type, region: region.value, ...params };
  if (secret) {
    try {
      payload.envelope = await seal(secret);
    } catch {
      setBusy(false);
      feedback('cryptoFailed', 'error');
      return;
    }
  }
  if (available) $UD.sendToPlugin(payload);
}

let dirty = false;
form.addEventListener('input', ({ target }) => {
  if ([mode, field('refresh'), devices].includes(target) || field('lan-panel').contains(target) || monitorCloud.contains(target)) dirty = true;
  if (target === region) method.value = region.value === 'cn' ? 'token' : 'email';
  if (target === mode || target === method || target === devices || target === region) updateControls();
  if ([mode, method, region].includes(target)) feedback('');
  if (target === field('serial')) {
    feedback(field('serial').value.trim().toUpperCase().startsWith('22E') ? 'p2s' : '');
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || !available) return;
  const common = { refreshMs: field('refresh').valueAsNumber };
  if (isCloud()) {
    if (!devices.value || !isSignedIn() || forceLogin) return feedback('cloudPrinterMissing', 'error');
    await sendCloud('cloud.select', { ...common, serial: devices.value,
      monitored: [...monitorCloud.querySelectorAll('input:checked')].map(({ value }) => value) });
    return;
  }
  setBusy(true);
  feedback('saving');
  const payload = {
    type: 'save', activeId: lanActive.value, printer: { id: lanDevices.value, name: field('name').value,
      ip: field('ip').value, serial: field('serial').value, enabled: field('lan-enabled').checked },
    ...common
  };
  if (codeField.value) {
    try {
      payload.ciphertext = await encrypt(codeField.value);
    } catch {
      setBusy(false);
      feedback('cryptoFailed', 'error');
      return;
    } finally {
      codeField.value = '';
    }
  }
  if (available) $UD.sendToPlugin(payload);
});

lanDevices.addEventListener('change', () => {
  showLan(lanDevices.value);
  dirty = false;
});
field('lan-new').addEventListener('click', () => {
  showLan('');
  field('name').focus();
});
field('lan-remove').addEventListener('click', () => {
  if (!lanDevices.value) return;
  setBusy(true);
  $UD.sendToPlugin({ type: 'lan.remove', id: lanDevices.value });
});
field('ams-unit').addEventListener('input', amsSuggestions);
field('ams-source').addEventListener('change', () => {
  amsSuggestions();
  updateControls();
});
field('action-save').addEventListener('click', () => {
  for (const id of ['ams-unit', 'ams-tray', 'ams-zone']) {
    const control = field(id);
    if (!control.hidden && !control.reportValidity()) return;
  }
  const options = {
    printerId: field('action-printer').value, targetId: field('action-target').value,
    external: field('ams-source').value === 'external'
  };
  for (const key of ['unit', 'tray', 'zone']) {
    const value = field(`ams-${key}`).valueAsNumber;
    options[key] = Number.isSafeInteger(value) ? value : null;
  }
  setBusy(true);
  $UD.sendToPlugin({ type: 'action.save', options });
});
tokenGuide.addEventListener('click', (event) => {
  const path = 'help/' + locale.guideFile(studioLanguage() ?? language, region.value);
  tokenGuide.href = './' + path;
  if ($UD.mode === 'simulate' || $UD.websocket?.readyState !== WebSocket.OPEN) return;
  event.preventDefault();
  $UD.openUrl('./property-inspector/' + path, true);
});

field('cloud-start').addEventListener('click', () => {
  const email = field('cloud-email').value.trim();
  const password = field('cloud-password');
  const token = field('cloud-token');
  if (method.value === 'token') {
    if (!token.value.trim()) return feedback('cloudTokenInvalid', 'error');
    void sendCloud('cloud.token', {}, { token: token.value });
    token.value = '';
  } else {
    if (region.value === 'cn' && /^(?:\+?86)?1\d{10}$/.test(email.replace(/[ -]/g, ''))) {
      method.value = 'token';
      updateControls();
      return feedback('cnTokenRequired', 'error');
    }
    if (!email || !field('cloud-email').checkValidity() || (method.value === 'password' && !password.value)) {
      return feedback('cloudInput', 'error');
    }
    if (method.value === 'password') {
      void sendCloud('cloud.password', {}, { email, password: password.value });
      password.value = '';
    } else {
      void sendCloud('cloud.email', {}, { email });
    }
  }
});

field('cloud-verify').addEventListener('click', () => {
  const input = field('cloud-code');
  if (!/^\d{6}$/.test(input.value)) return feedback('cloudInput', 'error');
  void sendCloud('cloud.code', {}, { code: input.value });
  input.value = '';
});
field('cloud-cancel').addEventListener('click', () => void sendCloud('cloud.cancel'));
field('cloud-list').addEventListener('click', () => void sendCloud('cloud.list'));
field('cloud-logout').addEventListener('click', () => void sendCloud('cloud.logout'));
field('cloud-replace').addEventListener('click', () => {
  forceLogin = true;
  method.value = region.value === 'cn' ? 'token' : 'email';
  updateControls();
  feedback('');
});
field('cloud-keep').addEventListener('click', () => {
  forceLogin = false;
  region.value = cloud.region;
  updateControls();
  feedback('');
});
field('cloud-panel').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.target.tagName !== 'INPUT') return;
  event.preventDefault();
  field(cloud.challenge ? 'cloud-verify' : 'cloud-start').click();
});

field('test').addEventListener('click', () => {
  if (busy || !available) return;
  if (dirty || savedMode !== mode.value || (isCloud() && devices.value !== selected)) {
    return feedback('dirty', 'error');
  }
  setBusy(true);
  feedback('testing');
  $UD.sendToPlugin({ type: 'test', mode: mode.value });
});

const retry = field('retry-init');
let bootTimer;
let connections = 0;
let loadAttempt = 0;
let loadId = Date.now();
let actionDirty = false;
controls.addEventListener('input', () => { actionDirty = true; });

function bootError(reason) {
  clearTimeout(bootTimer);
  available = false;
  setBusy(false);
  retry.hidden = false;
  feedback(reason, 'error');
}

function requestLocal(attempt = 1, retryRead = false) {
  clearTimeout(bootTimer);
  if ($UD.websocket?.readyState !== WebSocket.OPEN) return disconnected();
  if (attempt > 3) {
    bootError('settingsTimeout');
    $UD.sendToPlugin({ type: 'load.result', ok: false, attempt: loadAttempt });
    return;
  }
  loadAttempt = attempt;
  bootTimer = setTimeout(() => requestLocal(attempt + 1), [1000, 2000, 4000][attempt - 1]);
  $UD.sendToPlugin({ type: 'load', studioLanguage: studioLanguage(), attempt, loadId, retryRead });
}

function disconnected() {
  clearTimeout(bootTimer);
  clearInterval(statusTimer);
  clearTimeout(credentialTimer);
  available = false;
  for (const id of ['code', 'cloud-password', 'cloud-token', 'cloud-code']) field(id).value = '';
  if (connections >= 3) return bootError('disconnected');
  setBusy(false);
  feedback('disconnected', 'error');
  bootTimer = setTimeout(connectStudio, 500 * connections);
}

function connectStudio() {
  connections++;
  bootTimer = setTimeout(disconnected, 4000);
  try {
    $UD.connect('com.ulanzi.ulanzistudio.bambudeck.progress');
  } catch {
    disconnected();
  }
}

retry.addEventListener('click', () => {
  retry.hidden = true;
  connections = 0;
  feedback('loading');
  if ($UD.websocket?.readyState === WebSocket.OPEN) {
    available = false;
    updateControls();
    loadId++;
    requestLocal(1, cloud.status === 'cloudVault');
  } else connectStudio();
});

$UD.onConnected(() => {
  retry.hidden = true;
  loadId++;
  requestLocal();
  clearInterval(statusTimer);
  statusTimer = setInterval(() => {
    if (available && !busy && !document.hidden) $UD.sendToPlugin({ type: 'devices.status' });
  }, 2500);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && available && !busy) $UD.sendToPlugin({ type: 'devices.status' });
});
$UD.on('close', disconnected);
$UD.onSendToPropertyInspector(({ payload, param }) => {
  const message = payload ?? param;
  if (message?.type === 'settings') {
    if ($UD.websocket?.readyState !== WebSocket.OPEN ||
        (message.loadId != null && (message.loadId !== loadId || available))) return;
    if (message.loadError) return bootError('loadFailed');
    if (!Number.isFinite(message.refreshMs)) return bootError('settingsTimeout');
    clearTimeout(bootTimer);
    if (loadAttempt > 1 && !available) $UD.sendToPlugin({ type: 'load.result', ok: true, attempt: loadAttempt });
    connections = 0;
    retry.hidden = true;
    actionDirty = false;
    field('refresh').value = message.refreshMs;
    // Save acknowledgements may omit language. Keep the last Studio selection in that case.
    language = studioLanguage() ?? (message.language == null ? language : locale.normalize(message.language));
    mode.value = message.mode || 'lan';
    savedMode = mode.value;
    publicKey = message.publicKey || publicKey;
    available = true;
    dirty = false;
    setLan(message.printers, message.lanActiveId, message.editingId);
    setCloud(message.cloud, true);
    deviceView(message);
    setBusy(false);
    feedback(message.result || '', message.result ? 'ok' : '');
  } else if (!available) {
    return;
  } else if (message?.type === 'options') {
    if (available && !actionDirty) deviceView(message);
  } else if (message?.type === 'cloudResult') {
    const success = ['cloudSignedIn', 'cloudSelected', 'cloudListReady', 'cloudNoPrinters',
      'cloudEmailNeeded', 'cloudTotpNeeded', 'cloudLoggedOut', 'cloudCancelled'].includes(message.result);
    if (['cloudSignedIn', 'cloudNoPrinters', 'cloudLoggedOut'].includes(message.result)) forceLogin = false;
    if (message.result === 'cloudSelected') {
      savedMode = 'cloud';
      dirty = false;
    }
    if (message.result === 'cloudCsrf') method.value = region.value === 'cn' ? 'token' : 'email';
    setCloud(message.cloud, success && !forceLogin);
    deviceView(message);
    setBusy(false);
    feedback(cloud.challenge && success ? '' : message.result, success ? 'ok' : 'error', message.retryMs, message.detail);
  } else if (message?.type === 'devices' || message?.type === 'actionSaved') {
    if (message.type === 'devices' && (!dirty || cloud.status === 'cloudLoading')) {
      if (message.cloud && JSON.stringify(message.cloud) !== JSON.stringify(cloud)) {
        setCloud(message.cloud);
        updateControls();
      }
      if (savedMode === 'lan' && message.activeId && [...lanActive.options].some(({ value }) => value === message.activeId)) {
        lanActive.value = message.activeId;
      }
    }
    deviceView(message);
    if (message.type === 'actionSaved') {
      actionDirty = false;
      setBusy(false);
      feedback('actionSaved', 'ok');
    }
  } else if (message?.type === 'result') {
    setBusy(false);
    if (message.result === 'cloudReauth' || message.result === 'cloudMqttAuth') {
      cloud.status = message.result;
      updateControls();
    }
    const key = isCloud() && message.result === 'noData' ? 'cloudTestNoData' : message.result;
    feedback(key, message.result === 'ok' ? 'ok' : 'error');
  }
});

// Use the Studio locale with the plugin's own translated strings.
$UD.localizeUI = translate;
translate();
updateControls();
connectStudio();
