'use strict';

/*
 * Production entrypoint for a persistent-volume deployment.
 * The application keeps its operational state in CIOMY_DATA_DIR. On a new
 * volume, copy the sanitized bootstrap baseline once; never overwrite an existing state.
 */
const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..');
const isProduction = ['1', 'true', 'yes', 'on'].includes(String(process.env.CIOMY_PRODUCTION || '').trim().toLowerCase())
  || process.env.NODE_ENV === 'production';
/* Production data must live outside the deployed source tree so app redeploys
   do not replace operational schedules, reports, credentials, or settings.
   Hostinger can override this with CIOMY_DATA_DIR; HOME is the safe default. */
if (isProduction) {
  process.env.CIOMY_PRODUCTION = process.env.CIOMY_PRODUCTION || 'true';
  process.env.CIOMY_ONLINE_ONLY = process.env.CIOMY_ONLINE_ONLY || 'true';
}
const homeDir = process.env.HOME || process.env.USERPROFILE || appRoot;
const defaultDataDir = isProduction
  ? path.join(homeDir, '.ciomy-live-operations', 'data')
  : path.join(appRoot, 'data');
const dataDir = path.resolve(process.env.CIOMY_DATA_DIR || defaultDataDir);
fs.mkdirSync(dataDir, { recursive: true });
const mysqlConfigurationRequested = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']
  .some(name => String(process.env[name] || '').trim() !== '');
const bootstrapCandidates = [
  path.join(appRoot, 'data', 'bootstrap-state.json'),
  path.join(appRoot, 'data', 'default-state.json')
].filter(file => fs.existsSync(file));
const bootstrap = bootstrapCandidates[0];
for (const filename of ['default-state.json', 'state.json']) {
  const target = path.join(dataDir, filename);
  /* A packaged baseline may initialize an empty installation, but it must
     never masquerade as a newer local production state than an existing
     MySQL snapshot. server.js reads the baseline and seeds it only if MySQL
     has no snapshot yet. */
  if (filename === 'state.json' && mysqlConfigurationRequested) continue;
  if (!fs.existsSync(target) && bootstrap) {
    fs.copyFileSync(bootstrap, target);
    try { fs.chmodSync(target, 0o600); } catch {}
  }
}
try { fs.chmodSync(dataDir, 0o700); } catch {}

if (isProduction && (dataDir === appRoot || dataDir.startsWith(`${appRoot}${path.sep}`))) {
  console.warn('CIOMY_DATA_DIR berada di folder aplikasi. Atur CIOMY_DATA_DIR ke folder privat di luar folder deploy agar data tetap ada setelah redeploy.');
}

process.env.CIOMY_DATA_DIR = dataDir;
require(path.join(appRoot, 'server.js'));
