import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CONFIG,
  FIELD_BOUNDS,
  FocusConfigError,
  configFile,
  focusRoot,
  loadConfig,
  normalize,
  saveConfig,
} from '../src/config.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'lpipe-focus-config-'));
}

test('focusRoot follows DSH_HOME and missing file returns pressure defaults without creating directories', () => {
  const dir = makeTempDir();
  const prev = process.env.DSH_HOME;
  try {
    process.env.DSH_HOME = dir;
    const root = focusRoot();
    assert.equal(root, join(dir, 'life-focus'));
    const cfg = loadConfig(root);
    assert.deepEqual(cfg, {
      allSessions: false,
      includeSubagents: true,
      idleMinutes: 60,
      nudgePercent: 70,
      pressurePercent: 85,
      nudgeImages: 32,
      pressureImages: 40,
    });
    assert.equal(existsSync(root), false, 'missing config must not create empty directory');
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalize validates integer bounds and cross-field constraints', () => {
  assert.deepEqual(normalize({}), DEFAULT_CONFIG);
  for (const bound of ['min', 'max']) {
    const values = Object.fromEntries(Object.entries(FIELD_BOUNDS).map(([key, spec]) => [key, spec[bound]]));
    assert.deepEqual(normalize(values), { ...DEFAULT_CONFIG, ...values });
  }

  // Out of bounds or non-integer
  for (const bad of [
    null,
    [],
    'str',
    { allSessions: 'true' },
    { allSessions: 1 },
    { idleMinutes: 4 },
    { idleMinutes: 1441 },
    { idleMinutes: 60.5 },
    { nudgePercent: 0 },
    { pressurePercent: 100 },
    { nudgeImages: 0 },
    { pressureImages: 1001 },
    { nudgePercent: 70.5 },
    { pressureImages: '40' },
    { includeSubagents: 'false' },
    { includeSubagents: null },
    { nudgePercent: 85 },
    { pressurePercent: 60 },
    { nudgeImages: 40 },
    { pressureImages: 31 },
  ]) {
    assert.throws(() => normalize(bad), FocusConfigError);
  }
});

test('old character limits are ignored without disk writes and retired on the first valid save', () => {
  const root = makeTempDir();
  try {
    const file = configFile(root);
    const scope = { allSessions: true, includeSubagents: false, idleMinutes: 90 };
    const customExtension = { keep: true };
    const old = JSON.stringify({ ...scope, compactChars: 600000, nudgeChars: 400000, maxConclusionChars: 64000, customExtension });
    writeFileSync(file, old);
    assert.deepEqual(loadConfig(root), { ...DEFAULT_CONFIG, ...scope });
    assert.deepEqual(normalize({ nudgeChars: 'broken', compactChars: null, nudgeImages: 25 }), { ...DEFAULT_CONFIG, nudgeImages: 25 });
    for (const key of ['compactChars', 'nudgeChars', 'maxConclusionChars']) {
      assert.throws(() => saveConfig({ [key]: 32000, idleMinutes: 45 }, root), FocusConfigError);
    }
    assert.throws(() => saveConfig({ nudgePercent: 85 }, root), FocusConfigError);
    assert.equal(readFileSync(file, 'utf8'), old);
    const next = saveConfig({ includeSubagents: true }, root);
    assert.deepEqual(next, { ...DEFAULT_CONFIG, ...scope, includeSubagents: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...next, customExtension });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('corrupt or out-of-range disk config throws structured error and is never overwritten', () => {
  const root = makeTempDir();
  try {
    const file = configFile(root);
    writeFileSync(file, '{ broken json ');
    assert.throws(
      () => loadConfig(root),
      (err) => err instanceof FocusConfigError && err.code === 'focus/corrupt-config',
    );
    assert.throws(
      () => saveConfig({ idleMinutes: 45 }, root),
      (err) => err instanceof FocusConfigError && err.code === 'focus/corrupt-config',
    );
    assert.equal(readFileSync(file, 'utf8'), '{ broken json ', 'corrupt file must remain untouched');

    const invalid = JSON.stringify({ pressurePercent: 70, nudgePercent: 80, compactChars: 100000 });
    writeFileSync(file, invalid);
    assert.throws(
      () => loadConfig(root),
      (err) => err instanceof FocusConfigError && err.code === 'focus/corrupt-config',
    );

    assert.throws(() => saveConfig({ nudgePercent: 50 }, root), { code: 'focus/corrupt-config' });
    assert.equal(readFileSync(file, 'utf8'), invalid);

    const dirTarget = join(root, 'dir-as-config');
    mkdirSync(dirTarget, { recursive: true });
    mkdirSync(configFile(dirTarget), { recursive: true });
    assert.throws(() => loadConfig(dirTarget), FocusConfigError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('saveConfig supports partial updates, validates cross-field relations against saved config, and preserves unknown keys', () => {
  const root = makeTempDir();
  try {
    const file = configFile(root);
    writeFileSync(file, JSON.stringify({ idleMinutes: 90, customExtension: { keep: true } }, null, 2));

    const limits = { nudgePercent: 65, pressurePercent: 80, nudgeImages: 20, pressureImages: 30 };
    const saved = saveConfig(limits, root);
    assert.deepEqual(saved, {
      allSessions: false,
      includeSubagents: true,
      idleMinutes: 90,
      ...limits,
    });

    const toggled = saveConfig({ allSessions: true }, root);
    assert.equal(toggled.allSessions, true);
    assert.equal(toggled.pressurePercent, 80);
    assert.equal(toggled.includeSubagents, true);
    assert.deepEqual(saveConfig({ includeSubagents: false }, root), { ...toggled, includeSubagents: false });
    assert.deepEqual(saveConfig({ idleMinutes: 40 }, root), { ...toggled, includeSubagents: false, idleMinutes: 40 });

    const rawOnDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(rawOnDisk.customExtension, { keep: true });
    assert.equal(rawOnDisk.pressureImages, 30);
    for (const patch of [{ pressurePercent: 65 }, { nudgePercent: 81 }, { pressureImages: 19 }, { nudgeImages: 30 }]) {
      assert.throws(() => saveConfig(patch, root), { code: 'focus/bad-request' });
    }
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), rawOnDisk);

    // Reject unknown or empty patch fields
    for (const badPatch of [null, [], {}, { unknownKey: 1 }, { idleMinutes: '60' }, { allSessions: 'false' }, { includeSubagents: 1 }]) {
      assert.throws(() => saveConfig(badPatch, root), FocusConfigError);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
