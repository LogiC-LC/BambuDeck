import { globalAgent } from 'node:https';
import { brokerFor, cloudMqttPort, routeFor } from './routes.js';

const shapes = new Set(['empty', 'json', 'html', 'text', 'truncated']);
const markers = new Set(['challenge', 'captcha', 'please-login', 'csrf-missing-cookie',
  'csrf-missing-header', 'csrf-denied', 'forbidden', 'unauthorized', 'rate-limit', 'service-unavailable']);
const knownCodes = new Set([0, 4, 200, 400, 401, 403, 407, 418, 429, 500, 502, 503, 504]);
const network = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE', 'ABORT_ERR', 'ERR_SOCKET_TIMEOUT',
  'ECONNABORTED', 'ERR_SSL_TLSV1_ALERT_ACCESS_DENIED', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED']);
const mqttStages = new Set(['connect', 'subscribe', 'transport', 'credential']);
const mqttOutcomes = new Set(['started', 'accepted', 'auth', 'unreachable', 'timeout',
  'transport', 'subscription', 'rate', 'tls', 'expired', 'unavailable', 'restricted']);
const proxyMap = {
  httpsProxy: ['HTTPS_PROXY', 'https_proxy'], httpProxy: ['HTTP_PROXY', 'http_proxy'],
  allProxy: ['ALL_PROXY', 'all_proxy'], noProxy: ['NO_PROXY', 'no_proxy']
};

export function networkCode(code) {
  return network.has(code) ? code : undefined;
}

export function requestEnvironment(env = process.env) {
  const flags = Object.fromEntries(Object.entries(proxyMap).map(([key, names]) =>
    [key, names.some((name) => Boolean(env[name]))]));
  return {
    ...flags, environmentAgent: Boolean(globalAgent.options?.proxyEnv),
    mqttSocksProxy: Boolean(env.MQTTJS_SOCKS_PROXY)
  };
}

export function summarizeResponse(data, text, headers, status, truncated) {
  const isHtml = /^text\/html\b/i.test(headers['content-type'] ?? '') || /^\s*<(?:!doctype\s+html|html|head|title)\b/i.test(text);
  const format = truncated ? 'truncated' : !text.trim() ? 'empty'
    : data !== undefined ? 'json' : isHtml ? 'html' : 'text';
  const marker = new Set();
  if (String(headers['cf-mitigated'] ?? '').toLowerCase() === 'challenge' ||
      (isHtml && /Just a moment|challenges\.cloudflare\.com|cf-chl-|Attention Required.{0,20}Cloudflare/i.test(text))) {
    marker.add('challenge');
  }
  let appCode;
  let redactedText = false;
  for (const item of [data, data?.data]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item.code != null) {
      const code = ['string', 'number'].includes(typeof item.code) && /^\d{1,3}$/.test(item.code)
        ? Number(item.code) : undefined;
      if (knownCodes.has(code)) appCode = code;
    }
    const diagnostic = [item.message, item.error].filter((value) => typeof value === 'string' && value);
    for (const value of diagnostic) {
      const message = value.trim();
      if (/^please login[.!]?$|^token (?:has )?expired[.!]?$/i.test(message)) marker.add('please-login');
      else if (/^CSRF error:\s*missing_cookie\s*$/i.test(message)) marker.add('csrf-missing-cookie');
      else if (/^CSRF error:\s*missing_header\s*$/i.test(message)) marker.add('csrf-missing-header');
      else if (/^CSRF error:/i.test(message)) marker.add('csrf-denied');
      else if (/^forbidden[.!]?$|^access denied[.!]?$/i.test(message)) marker.add('forbidden');
      else if (/^unauthorized[.!]?$/i.test(message)) marker.add('unauthorized');
      else if (/^too many requests[.!]?$/i.test(message)) marker.add('rate-limit');
      else if (/^service unavailable[.!]?$/i.test(message)) marker.add('service-unavailable');
      else redactedText = true;
    }
    if (status === 418 && (Object.hasOwn(item, 'captchaId') ||
        diagnostic.some((value) => /captcha|not a robot/i.test(value)))) marker.add('captcha');
  }
  return { format, appCode, markers: [...marker], redactedText };
}

export function cloudTrace(event, detail) {
  if (!detail) return null;
  const { region, stage } = detail;
  if (event === 'cloud.http') {
    const route = routeFor(region, stage);
    if (!route || detail.host !== route.host || detail.path !== route.path || detail.method !== route.method) return null;
    const { status, body } = detail;
    const proxy = {};
    for (const key of [...Object.keys(proxyMap), 'environmentAgent']) proxy[key] = detail.proxy?.[key] === true;
    return {
      region, stage, ...route, status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
      auth: detail.bearer === true ? 'bearer' : 'none',
      proxy, net: networkCode(detail.net), node: process.versions.node,
      response: body && shapes.has(body.format) ? {
        format: body.format, appCode: knownCodes.has(body.appCode) ? body.appCode : undefined,
        markers: Array.isArray(body.markers) ? body.markers.filter((name) => markers.has(name)) : [],
        redactedText: body.redactedText === true
      } : undefined
    };
  }
  if (event === 'cloud.mqtt') {
    const host = brokerFor(region);
    if (!host || detail.host !== host || detail.port !== cloudMqttPort
      || !mqttStages.has(stage) || !mqttOutcomes.has(detail.result)) return null;
    return {
      region, stage, host, port: cloudMqttPort, result: detail.result,
      reasonCode: [0, 1, 2, 3, 4, 5, 128, 134, 135, 136, 137, 151, 159].includes(detail.reasonCode)
        ? detail.reasonCode : undefined,
      net: networkCode(detail.net), mqttSocksProxy: detail.mqttSocksProxy === true
    };
  }
  return null;
}
