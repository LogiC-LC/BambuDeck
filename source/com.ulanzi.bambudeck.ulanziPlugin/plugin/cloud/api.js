// Protocol fields follow BambuHelper (MIT). Each route has one fixed origin.
import { request } from 'node:https';

import { isRegion, routeFor } from './routes.js';
import { networkCode, requestEnvironment, summarizeResponse } from './trace.js';

export { brokerFor, isRegion } from './routes.js';
const userAgent = 'BambuDeck/1.2.1';
export const cloudRegion = (value) => value === 'cn' ? 'cn' : 'international';
export const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9._~+/-]{8,2300}={0,2}$/.test(value);
export const isSerial = (value) => typeof value === 'string' && /^[A-Z0-9]{4,32}$/.test(value);

export class CloudError extends Error {
  constructor(code, retryMs = 0, detail) {
    super(code);
    this.code = code;
    this.retryMs = retryMs;
    this.detail = detail;
  }
}

function retryDelay(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 60000;
  const delay = /^\d+$/.test(raw.trim()) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(delay) ? Math.max(60000, Math.min(delay, Number.MAX_SAFE_INTEGER / 2)) : 60000;
}

export async function requestCloudHttps(url, { method, headers, body, signal, limit }) {
  const deadline = AbortSignal.timeout(12000);
  return new Promise((resolve, reject) => {
    let status = null;
    const fail = (error) => reject({ code: error.code, status });
    const req = request(url, {
      method, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline
    }, (res) => {
      status = res.statusCode;
      let length = 0;
      const chunks = [];
      res.on('data', (chunk) => {
        length += chunk.length;
        if (length > limit) {
          resolve({ status, headers: res.headers, text: '', truncated: true });
          res.destroy();
        } else chunks.push(chunk);
      });
      res.once('end', () => resolve({
        status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8')
      }));
      res.once('error', fail);
    });
    req.once('error', fail);
    for (const [name, value] of Object.entries(headers)) req.setHeader(name, value);
    req.end(body);
  });
}

function expiry(token) {
  const sections = token.split('.');
  if (sections.length !== 3) return {};
  try {
    const claims = JSON.parse(Buffer.from(sections[1], 'base64url').toString('utf8'));
    return {
      username: username(claims.uid ?? claims.sub ?? claims.user_id),
      expires: Number.isSafeInteger(claims.exp) && claims.exp > 0 && claims.exp < 1e12 ? claims.exp * 1000 : null
    };
  } catch {
    return {};
  }
}

function username(raw) {
  const id = typeof raw === 'string' ? raw : Number.isSafeInteger(raw) ? String(raw) : '';
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
  return id.startsWith('u_') ? id : `u_${id}`;
}

function tokenFrom(data) {
  return [data?.accessToken, data?.token, data?.data?.accessToken, data?.data?.token].find(isToken);
}

function authReply(data) {
  const token = tokenFrom(data);
  if (token) return { token };
  const type = data?.loginType ?? data?.data?.loginType;
  const key = data?.tfaKey ?? data?.data?.tfaKey;
  if (type === 'tfa' || (!type && key)) {
    if (typeof key !== 'string' || !key || key.length > 2048) throw new CloudError('cloudResponse');
    return { challenge: 'totp', key };
  }
  if (type === 'verifyCode') return { challenge: 'email' };
  throw new CloudError('cloudDenied');
}

function cookie(headers, name) {
  for (const value of headers['set-cookie'] || []) {
    const pair = value.split(';', 1)[0];
    if (!pair.startsWith(`${name}=`)) continue;
    const secret = pair.slice(name.length + 1);
    if (/^[!-~]{1,4096}$/.test(secret) && !/[;,]/.test(secret)) return secret;
  }
  return null;
}

function normalizedPrinter(raw) {
  const serial = typeof raw?.dev_id === 'string' ? raw.dev_id.toUpperCase() : '';
  if (!isSerial(serial)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 64) : '';
  const product = raw.dev_product_name || raw.dev_model_name;
  return { serial, name: name || serial, model: typeof product === 'string' ? product.trim().slice(0, 48) : '' };
}

export class CloudApi {
  constructor({ transport = requestCloudHttps, now = Date.now, diagnostic = () => {} } = {}) {
    this.transport = transport;
    this.now = now;
    this.diagnostic = diagnostic;
    this.blockedUntil = new Map();
  }

  async json(region, stage, { value, token, headers = {}, signal, size = 32768 } = {}) {
    const route = routeFor(region, stage);
    if (!route) throw new CloudError('cloudRegionInvalid');
    const until = this.blockedUntil.get(region) ?? 0;
    if (until > this.now()) throw new CloudError('cloudCooldown', until - this.now(), { stage });
    const body = value === undefined ? undefined : JSON.stringify(value);
    const trace = { region, stage, ...route, bearer: Boolean(token), proxy: requestEnvironment() };
    let response;
    try {
      response = await this.transport(`https://${route.host}${route.path}`, {
        method: route.method, body, signal, limit: size,
        headers: {
          Accept: 'application/json', 'User-Agent': userAgent,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers
        }
      });
    } catch (error) {
      const net = networkCode(error?.code);
      const status = error?.status ?? null;
      this.diagnostic('cloud.http', { ...trace, status, net });
      const certificate = typeof net === 'string' && /CERT|ISSUER|SIGNATURE/.test(net);
      throw new CloudError(certificate ? 'cloudHttpTls' : 'cloudNetwork', 0, { stage, status, net });
    }
    const { status, headers: meta, text, truncated } = response;
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      // Non-JSON responses are identified separately from account errors.
    }
    const summary = summarizeResponse(data, text, meta, status, truncated);
    this.diagnostic('cloud.http', { ...trace, status, body: summary });
    const detail = { stage, status };
    const pause = (code, delay = 60000) => {
      this.blockedUntil.set(region, this.now() + delay);
      throw new CloudError(code, delay, detail);
    };
    if (status === 429) pause('cloudRate', retryDelay(meta['retry-after']));
    if (summary.markers.includes('challenge') || summary.markers.includes('captcha')) {
      pause('cloudChallenge', Math.max(300000, retryDelay(meta['retry-after'])));
    }
    if (status === 403) {
      if (stage === 'verifyTotp' && summary.markers.some((name) => name.startsWith('csrf-'))) {
        throw new CloudError('cloudCsrf', 0, detail);
      }
      pause('cloudBlocked');
    }
    if (status === 401) {
      const expired = token && (summary.appCode === 4 || summary.markers.includes('please-login'));
      throw new CloudError(expired ? 'cloudReauth' : 'cloudUnauthorized', 0, detail);
    }
    if (status === 407) throw new CloudError('cloudProxyAuth', 0, detail);
    if (status === 400) throw new CloudError('cloudDenied', 0, detail);
    if (status === 503) pause('cloudServer', retryDelay(meta['retry-after']));
    if (status >= 500) throw new CloudError('cloudServer', 0, detail);
    if (status >= 300 && status < 400) throw new CloudError('cloudRedirect', 0, detail);
    if (status < 200 || status >= 300 || truncated) throw new CloudError('cloudResponse', 0, detail);
    return { data, meta, detail };
  }

  async sendEmail(region, email, signal) {
    const { data, meta, detail } = await this.json(region, 'sendEmail', {
      value: { email, type: 'codeLogin' }, signal
    });
    if (/text\/html/i.test(meta['content-type'] ?? '')) throw new CloudError('cloudResponse', 0, detail);
    if (data?.success === false || data?.error || (typeof data?.code === 'number' && ![0, 200].includes(data.code))) {
      throw new CloudError('cloudDenied', 0, detail);
    }
    return { challenge: 'email' };
  }

  async login(region, email, credential, signal) {
    const stage = credential.code === undefined ? 'signIn' : 'verifyCode';
    const { data, detail } = await this.json(region, stage, {
      value: { account: email, ...credential }, signal
    });
    try {
      return authReply(data);
    } catch (error) {
      throw new CloudError(error.code, 0, detail);
    }
  }

  async totp(region, key, code, signal) {
    const csrf = await this.json(region, 'prepareTotp', { signal });
    const csrfCookie = cookie(csrf.meta, 'bbl_csrf_token');
    if (!csrfCookie) throw new CloudError('cloudCsrf', 0, csrf.detail);
    const { data, meta, detail } = await this.json(region, 'verifyTotp', {
      value: { tfaKey: key, tfaCode: code }, signal,
      headers: { 'x-bbl-csrf-token': csrfCookie, Cookie: `bbl_csrf_token=${csrfCookie}` }
    });
    const token = tokenFrom(data) ?? cookie(meta, 'token');
    if (!isToken(token)) throw new CloudError('cloudDenied', 0, detail);
    return { token };
  }

  async devices(region, token, signal) {
    const { data, detail } = await this.json(region, 'deviceList', {
      token, signal, size: 512 * 1024
    });
    const rows = [data?.devices, data?.data?.devices, data?.data].find(Array.isArray);
    if (!rows) throw new CloudError('cloudResponse', 0, detail);
    const unique = new Map();
    for (const row of rows) {
      const printer = normalizedPrinter(row);
      if (printer) unique.set(printer.serial, printer);
    }
    return [...unique.values()].slice(0, 300);
  }

  async authorize(region, token, signal) {
    if (!isToken(token)) throw new CloudError('cloudTokenInvalid');
    const hint = expiry(token);
    if (hint.expires && this.now() >= hint.expires) throw new CloudError('cloudReauth');
    let user = hint.username;
    if (region === 'cn') {
      const { data, detail } = await this.json(region, 'validateToken', { token, signal });
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new CloudError('cloudResponse', 0, detail);
      const profile = data.data ?? data;
      user = username(profile?.uidStr ?? profile?.uid ?? profile?.userId ?? profile?.user_id) || user;
    }
    const printers = await this.devices(region, token, signal);
    if (!user) {
      const { data, detail } = await this.json(region, 'resolveUser', { token, signal });
      const profile = data?.data ?? data;
      user = username(profile?.uidStr ?? profile?.uid ?? profile?.userId ?? profile?.user_id);
      if (!user) throw new CloudError('cloudResponse', 0, detail);
    }
    return { token, username: user, expires: hint.expires ?? null, region, printers };
  }
}
