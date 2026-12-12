import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = fileURLToPath(new URL('../../', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const folder = 'com.ulanzi.bambudeck.ulanziPlugin';
const source = join(sourceRoot, folder);
const require = createRequire(join(source, 'package.json'));
const { zipSync } = require('fflate');
const { version } = require('./package.json');
const release = version.replace(/^([0-9]+\.[0-9]+)\.0(?=-|$)/, '$1');
const archiveName = `BambuDeck-R${release}-Windows-macOS.zip`;
const checksumName = release === '1.0' ? 'SHA256SUMS.txt' : `SHA256SUMS-R${release}.txt`;
const { codes } = require('./assets/i18n/locales.js');
const inputs = ['assets', 'licenses', 'plugin', 'property-inspector',
  ...codes.map((locale) => `${locale}.json`), 'manifest.json', 'package.json', 'package-lock.json'];

function collect(path) {
  const files = Object.create(null);
  for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (['node_modules', '.bin', '.DS_Store'].includes(entry.name)) continue;
    const fullPath = join(path, entry.name);
    if (entry.isDirectory()) files[entry.name] = collect(fullPath);
    else if (entry.isFile()) files[entry.name] = readFileSync(fullPath);
  }
  return files;
}

function put(root, path, files) {
  let parent = root;
  const segments = path.split('/');
  for (const segment of segments.slice(0, -1)) parent = parent[segment] ??= Object.create(null);
  Object.assign(parent[segments.at(-1)] ??= Object.create(null), files);
}

const plugin = Object.create(null);
for (const entry of inputs) {
  const path = join(source, entry);
  plugin[entry] = entry.endsWith('.json') ? readFileSync(path) : collect(path);
}
const lock = JSON.parse(plugin['package-lock.json']);
for (const [path, record] of Object.entries(lock.packages)) {
  if (!path || record.dev || record.optional) continue;
  const installed = JSON.parse(readFileSync(join(source, path, 'package.json'), 'utf8'));
  if (installed.version !== record.version) throw new Error(`Run npm ci to restore ${path}@${record.version}`);
  put(plugin, path, collect(join(source, path)));
}

const zip = zipSync({ [folder]: plugin }, { level: 6, mtime: new Date(2020, 0, 1) });
const checksum = createHash('sha256').update(zip).digest('hex');
const temp = join(output, `.${archiveName}.${process.pid}.tmp`);
writeFileSync(temp, zip, { flag: 'wx' });
renameSync(temp, join(output, archiveName));
writeFileSync(join(output, checksumName), `${checksum}  ${archiveName}\n`);
console.log(join(output, archiveName));
