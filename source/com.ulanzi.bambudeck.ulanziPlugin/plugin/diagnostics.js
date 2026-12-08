import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cloudTrace } from './cloud/trace.js';

const reasons = ['auth', 'unreachable', 'timeout', 'subscription', 'transport', 'rate', 'tls'];
const cloudResults = ['cloudNetwork', 'cloudResponse', 'cloudRate', 'cloudCooldown', 'cloudBlocked',
  'cloudCsrf', 'cloudReauth', 'cloudDenied', 'cloudTokenInvalid', 'cloudVault', 'cloudBusy',
  'cloudChallengeExpired', 'cloudInput', 'cloudPrinterMissing', 'cloudSignedOut', 'cloudSignedIn',
  'cloudEmailNeeded', 'cloudTotpNeeded', 'cloudSelected', 'cloudListReady', 'cloudNoPrinters',
  'cloudLoggedOut', 'cloudCancelled', 'invalidRefresh', 'saveFailed', 'cloudUnauthorized', 'cloudChallenge',
  'cloudProxyAuth', 'cloudServer', 'cloudRedirect', 'cloudHttpTls', 'cloudRegionInvalid',
  'cloudRegionMismatch', 'cloudMqttAuth', 'cnTokenRequired'];
const allowed = new Set([
  'plugin.started', 'plugin.stopped', 'settings.saved', 'settings.readFailed', 'settings.writeFailed',
  'mqtt.connecting', 'mqtt.subscribed', 'mqtt.manualReconnect',
  'telemetry.live', 'telemetry.stale', 'telemetry.finished',
  ...cloudResults.map((result) => `cloud.result.${result}`),
  ...reasons.map((reason) => `mqtt.failed.${reason}`),
  ...[...reasons, 'ok', 'noData', 'unconfigured', 'changed',
    'cloudReauth', 'cloudRate', 'cloudCooldown', 'cloudBlocked', 'cloudVault', 'cloudTls',
    'cloudMqttAuth', 'cloudMqttServer', 'cloudMqttBlocked', 'cloudRegionInvalid'].map((result) => `mqtt.test.${result}`)
]);

export function diagnostics(dir) {
  const file = join(dir, 'diagnostics.log');
  return (event, detail) => {
    const safe = cloudTrace(event, detail);
    if (!safe && !allowed.has(event)) return;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 256 * 1024) {
        renameSync(file, join(dir, 'diagnostics.previous.log'));
      }
      appendFileSync(file, `${new Date().toISOString()} ${event}${safe ? ' ' + JSON.stringify(safe) : ''}\n`, { mode: 0o600 });
    } catch {
      // Status monitoring continues when the diagnostic directory is unavailable.
    }
  };
}
