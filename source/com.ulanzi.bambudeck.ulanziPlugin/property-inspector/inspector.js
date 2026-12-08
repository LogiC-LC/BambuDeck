'use strict';

const locale = globalThis.bambuLocales;

const field = (id) => document.getElementById(id);
const form = field('printer');
const codeField = field('code');
const studioLanguage = locale.normalize(new URLSearchParams(location.search).get('language'), null);
let language = studioLanguage ?? locale.normalize();
const mode = field('mode');
const region = field('cloud-region');
const method = field('cloud-method');
const tokenGuide = field('token-guide');
const devices = field('cloud-printer');
const result = field('result');
let cloud = { status: 'cloudSignedOut', printers: [] };
let publicKey;
let busy = true;
let available = false;
let forceLogin = false;
let loadingTimer;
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
  tokenGuide.href = './help/token.html?' + new URLSearchParams({ region: region.value, language });
  const statusKey = cloud.challenge ? 'cloudAwaitCode'
    : isSignedIn() && cloud.selected ? 'cloudAccountReady' : cloud.status;
  field('cloud-status').textContent = t(statusKey);
  field('cloud-status').dataset.tone = isSignedIn() ? 'ok'
    : ['cloudVault', 'cloudReauth', 'cloudMqttAuth'].includes(cloud.status) ? 'error' : '';
  field('cloud-start').textContent = t({ email: 'cloudSend', password: 'cloudSignIn', token: 'cloudUseToken' }[method.value]);
  field('cloud-code-label').textContent = t(cloud.challenge === 'totp' ? 'cloudTotp' : 'emailMethod');
  field('challenge-hint').textContent = t(cloud.challenge === 'totp' ? 'cloudTotpNeeded' : 'cloudEmailNeeded');
  if (devices.options.length) devices.options[0].textContent = t('cloudChoose');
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
  const lock = busy || !available;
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
  for (const control of field('lan-panel').querySelectorAll('input')) control.disabled = lock || cloudMode;
  for (const control of field('cloud-panel').querySelectorAll('input,select,button')) {
    control.disabled = lock || !cloudMode || Boolean(control.closest('[hidden]'));
  }
  region.disabled = lock || !cloudMode || challenge || pick;
  field('save').disabled = lock || (cloudMode && (!pick || !devices.value));
  field('test').disabled = lock;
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
  cloud = model;
  if (refreshRegion || cloud.challenge) region.value = cloud.region || 'international';
  if (refreshRegion && region.value === 'cn' && !cloud.challenge && !isSignedIn()) method.value = 'token';
  const options = [new Option(t('cloudChoose'), '')];
  for (const device of cloud.printers || []) {
    const caption = device.model ? `${device.name} · ${device.model}` : device.name;
    options.push(new Option(caption, device.serial));
  }
  devices.replaceChildren(...options);
  selected = cloud.selected || '';
  if (selected && options.some(({ value }) => value === selected)) devices.value = selected;
  else if (options.length === 2) devices.selectedIndex = 1;
  translate();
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
  if ([mode, field('refresh'), devices].includes(target) || field('lan-panel').contains(target)) dirty = true;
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
    await sendCloud('cloud.select', { ...common, serial: devices.value });
    return;
  }
  setBusy(true);
  feedback('saving');
  const payload = {
    type: 'save', printer: { name: field('name').value, ip: field('ip').value, serial: field('serial').value },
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

tokenGuide.addEventListener('click', (event) => {
  if ($UD.mode === 'simulate' || $UD.websocket?.readyState !== WebSocket.OPEN) return;
  event.preventDefault();
  $UD.openUrl('./property-inspector/help/token.html', true, { region: region.value, language });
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

$UD.onConnected(() => $UD.sendToPlugin({ type: 'load', studioLanguage }));
$UD.on('close', () => {
  available = false;
  for (const id of ['code', 'cloud-password', 'cloud-token', 'cloud-code']) field(id).value = '';
  setBusy(false);
  feedback('disconnected', 'error');
});
$UD.onSendToPropertyInspector(({ payload, param }) => {
  const message = payload ?? param;
  if (message?.type === 'settings') {
    const printer = message.printer || {};
    field('name').value = printer.name || '';
    field('ip').value = printer.ip || '';
    field('serial').value = printer.serial || '';
    field('refresh').value = message.refreshMs;
    language = studioLanguage ?? locale.normalize(message.language, language);
    mode.value = message.mode || 'lan';
    savedMode = mode.value;
    publicKey = message.publicKey || publicKey;
    available = true;
    savedCode = Boolean(printer.hasCode);
    codeField.value = '';
    dirty = false;
    setCloud(message.cloud, true);
    setBusy(false);
    if (message.loadError) feedback('loadFailed', 'error');
    else feedback(message.result || '', message.result ? 'ok' : '');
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
    setBusy(false);
    feedback(cloud.challenge && success ? '' : message.result, success ? 'ok' : 'error', message.retryMs, message.detail);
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
setBusy(true);
$UD.connect('com.ulanzi.ulanzistudio.bambudeck.progress');
