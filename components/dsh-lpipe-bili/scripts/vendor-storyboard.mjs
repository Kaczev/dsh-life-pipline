// Refresh the pinned source snapshot; never fetch from the network.
import { mkdir, writeFile, access } from 'node:fs/promises';
import { resolve, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isBuiltin } from 'node:module';

const commit = 'fa4477c7d4afa7feba3ccffa1c5c7f950b3d9028';
const version = '0.8.1';
const entries = ['pipeline.js', 'ytdlp.js', 'probe.js', 'sprite-index.js', 'danmaku.js', 'transcript-pass.js'];

if (!process.argv[2]) throw Error('Usage: node scripts/vendor-storyboard.mjs <upstream-checkout>');
const source = resolve(process.argv[2]);
// Read raw Git buffers to bypass working-tree edits and Windows checkout filters.
const git = (...args) => execFileSync('git', ['--no-lazy-fetch', '--no-replace-objects', '-C', source, ...args]);
const blob = path => {
  const bytes = git('cat-file', 'blob', `${commit}:${path}`);
  if (bytes.includes(0x0d)) throw Error(`Expected LF line endings in upstream blob: ${path}`);
  return bytes;
};
const pkg = JSON.parse(blob('package.json').toString('utf8'));
if (pkg.name !== 'dsh-video-storyboard' || pkg.version !== version) throw Error(`Expected dsh-video-storyboard@${version}`);

const target = fileURLToPath(new URL('../src/vendor/storyboard/', import.meta.url));
try { await access(target); throw Error('Snapshot already exists; review and remove it explicitly before refreshing'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const files = new Map();
function visit(path) {
  if (files.has(path)) return;
  const bytes = blob(path);
  files.set(path, bytes);
  if (!path.endsWith('.js')) return;
  const text = bytes.toString('utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"]([a-zA-Z0-9_@./:-]+)['"]/g)) {
    const spec = match[1];
    if (isBuiltin(spec)) continue;
    if (!spec.startsWith('./') && !spec.startsWith('../')) throw Error(`External import: ${path}: ${spec}`);
    const child = posix.join(posix.dirname(path), spec);
    if (!child.startsWith('src/storyboard/')) throw Error(`Unexpected source dependency: ${child}`);
    visit(child);
  }
}
for (const entry of entries) visit(`src/storyboard/${entry}`);
// ocr.js and shadow.js resolve these sidecars relative to their source files.
for (const path of ['src/ocr_bridge.py', 'src/storyboard/lnn-model.json', 'LICENSE', 'NOTICE', 'CREDITS.md']) visit(path);
const hashes = {};
for (const [path, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
  const dest = path.startsWith('src/storyboard/') ? `lib/${path.slice('src/storyboard/'.length)}` : path === 'src/ocr_bridge.py' ? 'ocr_bridge.py' : path;
  await mkdir(dirname(join(target, dest)), { recursive: true });
  await writeFile(join(target, dest), bytes, { flag: 'wx' });
  hashes[dest] = createHash('sha256').update(bytes).digest('hex');
}
const manifest = {
  name: pkg.name,
  version: pkg.version,
  repository: 'https://github.com/SAOS-3624/dsh-video-storyboard',
  commit,
  entries: entries.map(entry => `lib/${entry}`),
  files: hashes,
};
await writeFile(join(target, 'upstream.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`Vendored ${files.size} unchanged files from ${commit}`);
