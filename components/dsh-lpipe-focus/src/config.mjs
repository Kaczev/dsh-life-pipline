import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const focusRoot = () => join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'life-focus');
export const configFile = (root = focusRoot()) => join(root, 'config.json');

export const FIELD_BOUNDS = Object.freeze({
  idleMinutes: Object.freeze({ min: 5, max: 1440, default: 60, label: '最短缓存保护时长' }),
  comfortTokens: Object.freeze({ min: 0, max: 100_000_000, default: 256_000, label: '舒适工作窗口' }),
  nudgePercent: Object.freeze({ min: 1, max: 98, default: 70, label: '上下文整理提醒线' }),
  pressurePercent: Object.freeze({ min: 2, max: 99, default: 85, label: '上下文紧迫提醒线' }),
  targetPercent: Object.freeze({ min: 0.5, max: 97.5, step: 0.5, default: 40, label: '大抛弃回落目标' }),
  imageLimit: Object.freeze({ min: 1, max: 1000, default: 40, label: '图片整理提醒线' }),
});

const SCOPE_LABELS = Object.freeze({ allSessions: '所有顶层对话生效', includeSubagents: '包含子智能体' });

export const DEFAULT_CONFIG = Object.freeze({
  allSessions: false,
  includeSubagents: true,
  ...Object.fromEntries(Object.entries(FIELD_BOUNDS).map(([key, spec]) => [key, spec.default])),
});

const KNOWN_KEYS = new Set(Object.keys(DEFAULT_CONFIG));
const RETIRED_KEYS = ['compactChars', 'nudgeChars', 'maxConclusionChars', 'nudgeImages', 'pressureImages'];

export class FocusConfigError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FocusConfigError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function normalize(raw, errorCode = 'focus/invalid-config') {
  if (!isRecord(raw)) {
    throw new FocusConfigError(errorCode, '聚焦配置必须是对象。');
  }
  const config = { ...DEFAULT_CONFIG };
  for (const [key, label] of Object.entries(SCOPE_LABELS)) {
    if (!Object.hasOwn(raw, key)) continue;
    if (typeof raw[key] !== 'boolean') {
      throw new FocusConfigError(errorCode, `${label}（${key}）必须是布尔值。`, { field: key });
    }
    config[key] = raw[key];
  }
  for (const [key, spec] of Object.entries(FIELD_BOUNDS)) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value / (spec.step ?? 1)) || value < spec.min || value > spec.max) {
      throw new FocusConfigError(
        errorCode,
        `${spec.label}（${key}）必须是 ${spec.min}–${spec.max} 之间的${spec.step ? `${spec.step} 的倍数` : '整数'}。`,
        { field: key, min: spec.min, max: spec.max },
      );
    }
    config[key] = value;
  }
  // A legacy nudge can be as low as 1%. Never move that line on upgrade.
  if (!Object.hasOwn(raw, 'targetPercent')) {
    config.targetPercent = Math.min(DEFAULT_CONFIG.targetPercent, Math.max(FIELD_BOUNDS.targetPercent.min, config.nudgePercent - 1));
  }
  if (config.targetPercent >= config.nudgePercent) {
    throw new FocusConfigError(errorCode, '大抛弃回落目标必须低于上下文整理提醒线。', { field: 'targetPercent' });
  }
  if (config.nudgePercent >= config.pressurePercent) {
    throw new FocusConfigError(errorCode, '上下文整理提醒线必须低于紧迫提醒线。', { field: 'nudgePercent' });
  }
  if (!Object.hasOwn(raw, 'imageLimit') && (Object.hasOwn(raw, 'nudgeImages') || Object.hasOwn(raw, 'pressureImages'))) {
    const nudge = Object.hasOwn(raw, 'nudgeImages') ? raw.nudgeImages : 32;
    const pressure = Object.hasOwn(raw, 'pressureImages') ? raw.pressureImages : 40;
    if (!Number.isSafeInteger(nudge) || !Number.isSafeInteger(pressure) || nudge < 1 || nudge >= pressure || pressure > 1000) {
      throw new FocusConfigError(errorCode, '旧版图片提醒线无效，请检查 nudgeImages 和 pressureImages。', { field: 'imageLimit' });
    }
    // Preserve an individually tuned nudge, otherwise use the old upper line.
    config.imageLimit = pressure === 40 && nudge !== 32 ? nudge : pressure;
  }
  return config;
}

function readRawDiskConfig(root) {
  const path = configFile(root);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new FocusConfigError('focus/corrupt-config', `无法读取聚焦配置文件 ${path}：${error?.message ?? error}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new FocusConfigError(
      'focus/corrupt-config',
      `聚焦配置文件 ${path} JSON 格式损坏；已保留原文件未覆盖，请修复后重试（${error?.message ?? error}）。`,
    );
  }
  if (!isRecord(parsed)) {
    throw new FocusConfigError(
      'focus/corrupt-config',
      `聚焦配置文件 ${path} 顶层必须是 JSON 对象；已保留原文件未覆盖。`,
    );
  }
  return parsed;
}

export function loadConfig(root = focusRoot()) {
  const raw = readRawDiskConfig(root);
  if (raw === null) return { ...DEFAULT_CONFIG };
  return normalize(raw, 'focus/corrupt-config');
}

export function saveConfig(patch, root = focusRoot()) {
  if (!isRecord(patch)) {
    throw new FocusConfigError('focus/bad-request', '没有有效的聚焦配置字段。');
  }
  const keys = Object.keys(patch);
  if (keys.length === 0 || keys.some((key) => !KNOWN_KEYS.has(key))) {
    throw new FocusConfigError('focus/bad-request', '没有有效的聚焦配置字段。');
  }
  // Never overwrite malformed persisted configuration, even when patch would overwrite bad fields.
  const existing = readRawDiskConfig(root);
  // Resolve legacy defaults against the old warning line, before applying edits.
  const current = existing === null ? DEFAULT_CONFIG : normalize(existing, 'focus/corrupt-config');
  const next = normalize({ ...current, ...patch }, 'focus/bad-request');

  // Retire old fields only on an explicit successful save. Leave extensions alone.
  const merged = { ...existing, ...next };
  for (const key of RETIRED_KEYS) delete merged[key];
  writeFocusJson(root, configFile(root), merged);
  return next;
}

export function writeFocusJson(root, target, data) {
  mkdirSync(root, { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporary, target);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
}
