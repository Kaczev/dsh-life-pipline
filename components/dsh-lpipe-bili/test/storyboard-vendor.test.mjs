import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const source = new URL('src/', root);
const snapshot = new URL('vendor/storyboard/', source);
const manifestBytes = await readFile(new URL('upstream.json', snapshot));
const manifest = JSON.parse(manifestBytes);
const entryExports = {
  'lib/pipeline.js': ['runStoryboard', 'formatManifest'],
  'lib/ytdlp.js': ['discoverYtdlp'],
  'lib/probe.js': ['probeVideo'],
  'lib/sprite-index.js': ['fetchSpriteIndex'],
  'lib/danmaku.js': ['fetchDanmaku', 'summarizeDanmaku', 'formatDanmaku'],
  'lib/transcript-pass.js': ['prefetchTranscript', 'siteSubtitlesBelong'],
};
const sidecarsAndLicenses = ['ocr_bridge.py', 'lib/lnn-model.json', 'LICENSE', 'NOTICE', 'CREDITS.md'];
const imports = text => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"]([a-zA-Z0-9_@./:-]+)['"]/g)].map(m => m[1]);

async function listPaths(directory) {
  const base = fileURLToPath(directory);
  const paths = await readdir(base, { recursive: true, withFileTypes: true });
  return paths.filter(path => !path.isDirectory()).map(path =>
    relative(base, join(path.parentPath, path.name)).split(sep).join('/'));
}

test('vendored snapshot matches the pinned inventory and SHA-256 hashes', async () => {
  assert.equal(manifest.name, 'dsh-video-storyboard');
  assert.equal(manifest.version, '0.8.1');
  assert.equal(manifest.commit, 'fa4477c7d4afa7feba3ccffa1c5c7f950b3d9028');
  assert.deepEqual(manifest.entries, Object.keys(entryExports));
  assert.equal(manifestBytes.includes(0x0d), false, 'upstream.json must use LF');
  assert.deepEqual((await listPaths(snapshot)).sort(),
    ['.gitattributes', 'INDEX.md', 'upstream.json', ...Object.keys(manifest.files)].sort());
  for (const [path, sha256] of Object.entries(manifest.files)) {
    const bytes = await readFile(new URL(path, snapshot));
    assert.equal(bytes.includes(0x0d), false, `${path} must use LF`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, path);
  }
});

test('the six entries reach only snapshotted sources or Node builtins', async () => {
  const seen = new Set();
  async function visit(url) {
    assert.ok(url.href.startsWith(snapshot.href), `dependency outside snapshot: ${url.href}`);
    const path = url.href.slice(snapshot.href.length);
    if (seen.has(path)) return;
    seen.add(path);
    assert.ok(Object.hasOwn(manifest.files, path), `missing snapshot entry: ${path}`);
    for (const spec of imports(await readFile(url, 'utf8'))) {
      if (isBuiltin(spec)) continue;
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${path}: ${spec}`);
      await visit(new URL(spec, url));
    }
  }
  for (const entry of manifest.entries) await visit(new URL(entry, snapshot));
  assert.deepEqual([...seen, ...sidecarsAndLicenses].sort(), Object.keys(manifest.files).sort());
});

test('vendored entries import and resolve their bundled runtime assets', async () => {
  for (const [entry, names] of Object.entries(entryExports)) {
    const mod = await import(new URL(entry, snapshot));
    for (const name of names) assert.equal(typeof mod[name], 'function', `${entry}: ${name}`);
  }
  const { OCR_BRIDGE } = await import(new URL('lib/ocr.js', snapshot));
  assert.equal(OCR_BRIDGE, fileURLToPath(new URL('ocr_bridge.py', snapshot)));
  assert.ok((await stat(OCR_BRIDGE)).isFile());

  const { loadLiquidModel } = await import(new URL('lib/shadow.js', snapshot));
  const model = await loadLiquidModel();
  assert.equal(model.path, fileURLToPath(new URL('lib/lnn-model.json', snapshot)));
  assert.ok(model.model.heads.includes('cut'));
});

test('Bili imports only local storyboard entries and has no upstream npm dependency', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    assert.equal(pkg[field]?.['dsh-video-storyboard'], undefined);
  }
  assert.ok(pkg.files.includes('src'));

  const expectedImports = {
    'watch.mjs': ['lib/ytdlp.js', 'lib/probe.js'],
    'storyboard-worker.mjs': ['lib/pipeline.js'],
    'site-media.mjs': ['lib/sprite-index.js', 'lib/danmaku.js'],
    'api.mjs': ['lib/transcript-pass.js'],
  };
  const actualImports = new Map();
  for (const path of await listPaths(source)) {
    const url = new URL(path, source);
    if (url.href.startsWith(snapshot.href) || !/\.[cm]?js$/.test(path)) continue;
    for (const spec of imports(await readFile(url, 'utf8'))) {
      assert.doesNotMatch(spec, /^dsh-video-storyboard(?:\/|$)/, path);
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const imported = new URL(spec, url);
      if (!imported.href.startsWith(snapshot.href)) continue;
      const entry = imported.href.slice(snapshot.href.length);
      assert.ok(manifest.entries.includes(entry), `${path}: ${entry} is not an entry`);
      if (!actualImports.has(path)) actualImports.set(path, new Set());
      actualImports.get(path).add(entry);
    }
  }
  for (const [path, entries] of Object.entries(expectedImports)) {
    for (const entry of entries) assert.ok(actualImports.get(path)?.has(entry), `${path}: missing ${entry}`);
  }
});
