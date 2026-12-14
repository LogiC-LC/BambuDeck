import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import locale from '../assets/i18n/locales.js';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cloudTrace, networkCode } from './cloud/trace.js';

const reasons = ['auth', 'unreachable', 'timeout', 'subscription', 'transport', 'rate', 'tls', 'stale'];
const cloudResults = ['cloudNetwork', 'cloudResponse', 'cloudRate', 'cloudCooldown', 'cloudBlocked',
  'cloudCsrf', 'cloudReauth', 'cloudDenied', 'cloudTokenInvalid', 'cloudVault', 'cloudBusy',
  'cloudChallengeExpired', 'cloudInput', 'cloudPrinterMissing', 'cloudSignedOut', 'cloudSignedIn',
  'cloudEmailNeeded', 'cloudTotpNeeded', 'cloudSelected', 'cloudListReady', 'cloudNoPrinters',
  'cloudLoggedOut', 'cloudCancelled', 'invalidRefresh', 'saveFailed', 'cloudUnauthorized', 'cloudChallenge',
  'cloudProxyAuth', 'cloudServer', 'cloudRedirect', 'cloudHttpTls', 'cloudRegionInvalid',
  'cloudRegionMismatch', 'cloudMqttAuth', 'cnTokenRequired'];
const telemetryEvents = new Set([
  'mqtt.connecting', 'mqtt.subscribed', 'mqtt.manualReconnect', 'mqtt.autoReconnect',
  'cloud.topic.granted', 'cloud.topic.denied', 'cloud.topic.firstReport', 'cloud.topic.singleFallback',
  'pushall.request', 'pushall.result',
  'telemetry.live', 'telemetry.stale', 'telemetry.recovered', 'telemetry.offline', 'telemetry.finished', 'telemetry.health',
  'host.connected', 'host.disconnected', 'host.error',
  ...reasons.map((reason) => `mqtt.failed.${reason}`)
]);
const allowed = new Set([
  'plugin.started', 'plugin.stopped', 'settings.saved', 'settings.readFailed', 'settings.writeFailed',
  ...telemetryEvents,
  ...cloudResults.map((result) => `cloud.result.${result}`),
  ...[...reasons, 'ok', 'noData', 'unconfigured', 'changed',
    'cloudReauth', 'cloudRate', 'cloudCooldown', 'cloudBlocked', 'cloudVault', 'cloudTls',
    'cloudMqttAuth', 'cloudMqttServer', 'cloudMqttBlocked', 'cloudRegionInvalid'].map((result) => `mqtt.test.${result}`)
]);

const modes = new Set(['lan', 'cloud']);
const mqttStates = new Set(['disconnected', 'connecting', 'connected', 'subscribed', 'closing', 'suspended']);
const linkStates = new Set(['connecting', 'online', 'offline', 'reauth', 'rateLimited', 'blocked', 'standby', 'unconfigured']);
const freshnessStates = new Set(['waiting', 'live', 'stale', 'none']);
const printerStates = new Set(['idle', 'printing', 'paused', 'preparing', 'finished', 'fault', 'unknown']);
const subscriptionStates = new Set(['pending', 'granted', 'denied', 'deferred', 'lan']);
const pushResults = new Set(['pending', 'ok', 'timeout', 'publishError', 'none']);
const pushTriggers = new Set(['initial', 'periodic', 'stale', 'retry', 'probe', 'test']);
const hostStates = new Set(['connecting', 'open', 'closed', 'unknown']);
const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const safeIso = (value) => (value === null ? null : typeof value === 'string' && isoPattern.test(value) ? value : undefined);
const safeInt = (value) => (Number.isInteger(value) && value >= 0 && value <= 86_400_000_000 ? value : undefined);
const safeEnum = (set, value) => (set.has(value) ? value : undefined);

export function telemetryTrace(event, detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail) || !telemetryEvents.has(event)) return null;
  const out = {};
  const set = (key, value) => {
    if (value !== undefined) out[key] = value;
  };
  set('mode', safeEnum(modes, detail.mode));
  set('deviceIndex', safeInt(detail.deviceIndex));
  set('mqttState', safeEnum(mqttStates, detail.mqttState));
  set('hostState', safeEnum(hostStates, detail.hostState));
  set('link', safeEnum(linkStates, detail.link));
  set('freshness', safeEnum(freshnessStates, detail.freshness));
  if (typeof detail.printerOnline === 'boolean') out.printerOnline = detail.printerOnline;
  set('printerState', safeEnum(printerStates, detail.printerState));
  set('subscription', safeEnum(subscriptionStates, detail.subscription));
  set('lastHeartbeatAt', safeIso(detail.lastHeartbeatAt));
  set('lastStatusAt', safeIso(detail.lastStatusAt));
  set('lastChangeAt', safeIso(detail.lastChangeAt));
  set('lastUiRefreshAt', safeIso(detail.lastUiRefreshAt));
  set('staleDurationMs', safeInt(detail.staleDurationMs));
  set('trigger', safeEnum(pushTriggers, detail.trigger ?? detail.pushallTrigger));
  set('result', safeEnum(pushResults, detail.result ?? detail.pushallResult));
  set('seq', safeInt(detail.seq));
  set('latencyMs', safeInt(detail.latencyMs));
  set('pushFailures', safeInt(detail.pushFailures));
  set('reconnectCount', safeInt(detail.reconnectCount));
  set('net', networkCode(detail.net));
  return Object.keys(out).length ? out : null;
}

const version = createRequire(import.meta.url)('../package.json').version;
const startupEvents = new Set([
  'plugin.started', 'plugin.stopping', 'plugin.stopped', 'plugin.uncaughtException', 'plugin.unhandledRejection',
  'settings.load.begin', 'settings.load.complete', 'settings.readFailed', 'credentials.restore',
  'controller.initializing', 'controller.ready', 'registry.ready', 'host.connecting', 'host.registration',
  'action.registered', 'action.restored', 'action.active', 'action.cleared', 'action.ignored',
  'settings.request', 'settings.received', 'inspector.load', 'inspector.reply', 'icon.first',
  'init.timeout', 'init.retry', 'init.recovered', 'init.failed', 'init.cancelled'
]);
const stages = new Set(['host', 'registration', 'actions', 'settings', 'config', 'credentials', 'controller',
  'inspector', 'shutdown', 'icon', 'add', 'setactive', 'didReceiveSettings', 'paramfromapp', 'paramfromplugin']);
const outcomes = new Set(['sent', 'confirmed', 'traffic', 'rejected', 'failed', 'restored', 'missing', 'mismatch',
  'expired', 'skipped', 'loaded', 'new', 'timeout', 'invalid', 'late', 'closed', 'signal', 'exception', 'empty']);
const languageCodes = new Set(locale.codes);
function startupTrace(event, detail = {}) {
  if (!startupEvents.has(event)) return null;
  const out = { stage: safeEnum(stages, detail.stage), result: safeEnum(outcomes, detail.result),
    mode: safeEnum(modes, detail.mode), language: safeEnum(languageCodes, detail.language) };
  if (event === 'plugin.started') out.version = version;
  if (event === 'plugin.started' || event === 'inspector.load') {
    const raw = detail.rawLanguage;
    out.rawLanguage = raw == null ? 'missing' : typeof raw === 'string' &&
      /^[a-z]{2}(?:[-_](?:Hans|Hant))?(?:[-_][a-z]{2})?$/i.test(raw) ? raw : 'unknown';
  }
  for (const field of ['attempt', 'count', 'active', 'restored', 'printers', 'elapsedMs']) {
    if (detail[field] !== undefined) out[field] = safeInt(detail[field]);
  }
  return out;
}

export function diagnostics(dir) {
  const sessionId = randomUUID();
  const pid = process.pid;
  const file = join(dir, 'diagnostics.log');
  return (event, detail) => {
    const safe = startupTrace(event, detail) ?? cloudTrace(event, detail) ?? telemetryTrace(event, detail);
    if (!safe && !allowed.has(event)) return;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 256 * 1024) {
        renameSync(file, join(dir, 'diagnostics.previous.log'));
      }
      appendFileSync(file, `${new Date().toISOString()} ${event} ${JSON.stringify({ pid, sessionId, ...safe })}\n`, { mode: 0o600 });
    } catch {
      // Status monitoring continues when the diagnostic directory is unavailable.
    }
  };
}
