import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const templatePath = path.join(root, 'worker', 'index.template.js');
// Keep the source worker and the Sites deployment entrypoint in sync. The
// Sites workflow packages dist/server/index.js, while local checks and other
// tooling use worker/index.js.
const outputPaths = [
  path.join(root, 'worker', 'index.js'),
  path.join(root, 'dist', 'server', 'index.js')
];
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const siteAppVersion = `V${packageJson.version}-SITES`;

const textAssets = [
  'index.html',
  'app.js',
  'styles.css',
  'performance-engine.js',
  'analytics-engine.js',
  'carryover-engine.js',
  'host-target-plan.js',
  'freelance-target-engine.js',
  'pic-clock.js',
  'pic-clock.css',
  'manifest.webmanifest',
  'qrcode.min.js',
  'modules/kpi-draft-store.js'
];

const binaryAssets = [
  'assets/ciomy-logo.png',
  'assets/studio-bila.jpg',
  'assets/studio-bintang.jpg',
  'assets/platform-tiktok.jpeg',
  'assets/platform-shopee.jpeg',
  'assets/platform-lazada.jpeg',
  'assets/host-ranking/medal-bronze.png',
  'assets/host-ranking/medal-silver.png',
  'assets/host-ranking/medal-gold.png',
  'assets/host-ranking/medal-diamond.png',
  'assets/host-ranking/podium-silver.png',
  'assets/host-ranking/podium-gold.png',
  'assets/host-ranking/podium-bronze.png',
  'assets/host-ranking/crown.png',
  'assets/host-ranking/weekly-top-banner.png',
  'assets/host-ranking/medal-gold-laurel.png',
  'assets/host-ranking/medal-diamond-laurel.png',
  'assets/host-ranking/medal-silver-laurel.png',
  'assets/screen-monitor/ciomy-mascot-headset.png',
  'assets/screen-monitor/ciomy-mascot-wink.png'
];

function readBootstrap() {
  const source = path.join(root, 'data', 'bootstrap-state.json');
  const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
  const scrub = value => {
    if (Array.isArray(value)) return value.map(scrub);
    if (!value || typeof value !== 'object') return value;
    const next = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/password|secret|smtp|whatsapp.*token|access_token/i.test(key)) continue;
      next[key] = scrub(entry);
    }
    return next;
  };
  return scrub(parsed);
}

function buildAssets() {
  const assets = {};
  for (const relative of textAssets) {
    const filename = path.join(root, relative);
    if (!fs.existsSync(filename)) throw new Error(`Missing static asset: ${relative}`);
    assets[`/${relative}`] = {
      kind: 'text',
      value: fs.readFileSync(filename, 'utf8')
    };
  }
  for (const relative of binaryAssets) {
    const filename = path.join(root, relative);
    if (!fs.existsSync(filename)) throw new Error(`Missing binary asset: ${relative}`);
    assets[`/${relative}`] = {
      kind: 'base64',
      value: fs.readFileSync(filename).toString('base64')
    };
  }
  return assets;
}

const template = fs.readFileSync(templatePath, 'utf8');
const output = template
  // Use replacer functions so JavaScript sequences such as `$$`, `$&`, and
  // `$'` inside the embedded UI are copied literally instead of being
  // interpreted by String.replace's replacement-string grammar.
  .replace('__STATIC_ASSETS__', () => JSON.stringify(buildAssets()))
  .replace('__BOOTSTRAP_STATE__', () => JSON.stringify(readBootstrap()))
  .replace('__APP_VERSION__', () => siteAppVersion);

for (const outputPath of outputPaths) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, output);
  console.log(`Generated ${path.relative(root, outputPath)} (${Buffer.byteLength(output)} bytes)`);
}

/* The Sites artifact is native ESM. Give Node's local validator an explicit
   package scope so validation does not rely on syntax detection. This file is
   isolated to dist/server and does not change the CommonJS Node.js app. */
fs.writeFileSync(path.join(root, 'dist', 'server', 'package.json'), '{"type":"module"}\n');
