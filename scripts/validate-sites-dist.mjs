import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerPath = path.join(root, 'dist', 'server', 'index.js');
const manifestPath = path.join(root, 'dist', '.openai', 'hosting.json');
if (!fs.existsSync(workerPath) || !fs.existsSync(manifestPath)) throw new Error('Worker build output is incomplete.');
JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const module = await import(`${pathToFileURL(workerPath).href}?validate=${Date.now()}`);
if (typeof module.default?.fetch !== 'function') throw new Error('Worker artifact must export default.fetch.');
console.log('Site artifact is valid ESM and exports default.fetch');
