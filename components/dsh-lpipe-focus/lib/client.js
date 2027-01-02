window.__ModuleLoader__.load({
  id: "dsh-lpipe-focus",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
'use strict';

/**
 * The settings block of the focus pipeline (`dsh-lpipe-focus`).
 * Contributes a single compact card to `lpipe.settings.panel` (`id: 'focus'`),
 * reading and saving scope and threshold settings through `/api/dsh-lpipe-focus`.
 */
const React = require('react');

const h = React.createElement;

const RPC_ENDPOINT = 'dsh-lpipe-focus';
const PANEL_SLOT = 'lpipe.settings.panel';
const PANEL_ID = 'focus';
const PANEL_ORDER = 85;

const focusAccent = 'color-mix(in srgb, #5985b8 54%, var(--dsw-alias-label-primary))';
const COLORS = {
  text: 'var(--dsw-alias-label-primary)',
  muted: 'var(--dsw-alias-label-secondary)',
  faint: 'var(--dsw-alias-label-tertiary)',
  border: 'var(--dsw-alias-border-l1)',
  borderStrong: 'var(--dsw-alias-border-l2)',
  bg: 'var(--dsw-alias-bg-layer-1)',
  soft: 'var(--dsw-alias-bg-layer-2)',
  hover: 'var(--dsw-alias-interactive-bg-hover)',
  accent: focusAccent,
  fill: '#426b9b',
  onAccent: 'var(--dsw-alias-label-on-color)',
  thumb: 'var(--dsw-alias-label-on-color)',
  success: 'var(--dsw-alias-state-success-primary)',
  warning: 'var(--dsw-alias-state-warn-primary)',
  danger: 'var(--dsw-alias-state-error-primary)',
  faintDanger: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)',
  accentLine: `color-mix(in srgb, ${focusAccent} 32%, transparent)`,
  accentBg: `color-mix(in srgb, ${focusAccent} 12%, transparent)`,
};

const card = {
  border: `1px solid ${COLORS.border}`,
  borderRadius: 'var(--dsw-radius-lg)',
  background: COLORS.bg,
  padding: '12px 14px 10px',
  marginBottom: 0,
};

const head = { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' };
const titleWrap = { display: 'flex', alignItems: 'center', gap: 8 };
const FOCUS_STYLE_CSS = [
  '.lpipe-focus-control:not([data-invalid="true"]):focus-within{',
  `border-color:${COLORS.accent}!important;`,
  `box-shadow:0 0 0 2px color-mix(in srgb, ${COLORS.accent} 16%, transparent);}`,
  '@keyframes lpipe-focus-spin{to{transform:rotate(360deg)}}',
  '.lpipe-focus-spin{animation:lpipe-focus-spin .9s linear infinite}',
  '@media(prefers-reduced-motion:reduce){.lpipe-focus-spin{animation:none}}',
].join('');
const badge = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: 999,
  border: `1px solid ${COLORS.accentLine}`,
  background: COLORS.accentBg,
  color: COLORS.accent,
  fontSize: 10.5,
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

const desc = { margin: '0 0 10px', fontSize: 11.5, lineHeight: 1.5, color: COLORS.muted };

const scopeRow = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '8px 10px',
  marginBottom: 10,
  borderRadius: 'var(--dsw-radius-sm)',
  border: `1px solid ${COLORS.border}`,
  background: COLORS.soft,
};
const scopeTitle = { fontSize: 11, fontWeight: 650, color: COLORS.text, lineHeight: 1.4 };
const scopeHint = { marginTop: 2, fontSize: 10, color: COLORS.faint, lineHeight: 1.45 };

function switchTrackStyle(on, disabled) {
  return {
    position: 'relative',
    width: 36,
    height: 20,
    padding: 0,
    borderRadius: 999,
    border: `1px solid ${on ? COLORS.accent : COLORS.borderStrong}`,
    background: on ? COLORS.fill : COLORS.borderStrong,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    flex: 'none',
    transition: 'background 150ms, border-color 150ms, opacity 150ms',
  };
}

function switchThumbStyle(on) {
  return {
    position: 'absolute',
    top: 2,
    left: 2,
    width: 14,
    height: 14,
    borderRadius: 999,
    background: COLORS.thumb,
    transform: on ? 'translateX(16px)' : 'none',
    transition: 'transform 150ms',
  };
}

const grid = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
  gap: '9px 10px',
  marginTop: 10,
};

const field = { minWidth: 0 };
const fieldHead = { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 4 };
const fieldName = { fontSize: 10.5, fontWeight: 650, color: COLORS.muted, overflowWrap: 'anywhere' };
const fieldRange = { fontSize: 9.5, color: COLORS.faint, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };

const control = {
  display: 'flex',
  alignItems: 'center',
  overflow: 'hidden',
  border: `1px solid ${COLORS.borderStrong}`,
  borderRadius: 'var(--dsw-radius-sm)',
  background: COLORS.soft,
};
const invalidControl = {
  ...control,
  border: `1px solid ${COLORS.danger}`,
  boxShadow: `0 0 0 2px ${COLORS.faintDanger}`,
};
const input = {
  width: '100%',
  minWidth: 0,
  border: 0,
  outline: 0,
  background: 'transparent',
  padding: '6px 8px',
  color: COLORS.text,
  fontSize: 12.5,
  fontFamily: 'inherit',
  fontVariantNumeric: 'tabular-nums',
};
const suffix = { flex: 'none', padding: '0 8px 0 2px', color: COLORS.faint, fontSize: 10.5 };

const foot = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  marginTop: 11,
  paddingTop: 9,
  borderTop: `1px solid ${COLORS.border}`,
  flexWrap: 'wrap',
};
const statusRow = {
  flex: '1 1 260px',
  minWidth: 0,
  overflowWrap: 'anywhere',
  display: 'flex',
  alignItems: 'flex-start',
  gap: 6,
  fontSize: 10.5,
  lineHeight: 1.5,
  color: COLORS.muted,
};
const actions = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
const dot = { flex: 'none', width: 6, height: 6, marginTop: 4, borderRadius: 999, background: COLORS.faint };

const FIELDS = Object.freeze([
  { key: 'idleMinutes', label: '最短缓存保护时长（默认：60 分钟）', unit: '分钟', min: 5, max: 1440, fallback: 60, hint: 'idle' },
  { key: 'comfortTokens', label: '舒适工作窗口（默认：256K）', unit: 'token', min: 0, max: 100_000_000, fallback: 256_000, hint: 'comfort' },
  { key: 'nudgePercent', label: '上下文整理提醒线（默认：70%）', unit: '%', min: 1, max: 98, fallback: 70 },
  { key: 'pressurePercent', label: '上下文紧迫提醒线（默认：85%）', unit: '%', min: 2, max: 99, fallback: 85 },
  { key: 'targetPercent', label: '大抛弃回落目标（默认：40%）', unit: '%', min: 0.5, max: 97.5, step: 0.5, fallback: 40, hint: 'target' },
  { key: 'imageLimit', label: '图片整理提醒线（默认：40 张）', unit: '张', min: 1, max: 1000, fallback: 40, hint: 'image' },
]);

const SCOPE_LABELS = Object.freeze({ allSessions: '所有顶层对话生效', includeSubagents: '包含子智能体' });

const DEFAULT_VALUES = Object.freeze({
  allSessions: false,
  includeSubagents: true,
  ...Object.fromEntries(FIELDS.map((item) => [item.key, item.fallback])),
});

function parseFieldValue(raw, item) {
  const text = String(raw ?? '').trim();
  const format = item?.step ? /^\d+(?:\.[05])?$/ : /^\d+$/;
  return format.test(text) ? Number(text) : NaN;
}

function displayValues(values) {
  return Object.fromEntries(
    FIELDS.map((item) => [item.key, String(values?.[item.key] ?? item.fallback)]),
  );
}

function validateDraft(draft = {}) {
  const values = {};
  const errors = {};
  for (const item of FIELDS) {
    const raw = draft?.[item.key] == null ? '' : String(draft[item.key]).trim();
    if (raw === '') {
      errors[item.key] = `${item.label.split('（')[0]}不能为空。`;
      continue;
    }
    const parsed = parseFieldValue(raw, item);
    if (!Number.isSafeInteger(parsed / (item.step ?? 1))) {
      errors[item.key] = `${item.label.split('（')[0]}必须是${item.step ? ` ${item.step}% 的倍数` : '整数'}。`;
      continue;
    }
    if (parsed < item.min || parsed > item.max) {
      errors[item.key] = `${item.label.split('（')[0]}需在 ${item.min}–${item.max} 之间。`;
      continue;
    }
    values[item.key] = parsed;
  }
  if (values.nudgePercent >= values.pressurePercent) errors.nudgePercent = '上下文整理提醒线必须低于紧迫提醒线。';
  if (values.targetPercent >= values.nudgePercent) errors.targetPercent = '大抛弃回落目标必须低于上下文整理提醒线。';
  return { values, errors };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const config = {};
  for (const key of Object.keys(SCOPE_LABELS)) {
    config[key] = Object.hasOwn(raw, key) ? raw[key] : DEFAULT_VALUES[key];
    if (typeof config[key] !== 'boolean') return null;
  }
  for (const item of FIELDS) {
    const value = raw[item.key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value / (item.step ?? 1)) || value < item.min || value > item.max) {
      return null;
    }
    config[item.key] = value;
  }
  if (config.targetPercent >= config.nudgePercent || config.nudgePercent >= config.pressurePercent) return null;
  return config;
}

function configOf(reply) {
  if (!reply || reply.ok === false) return null;
  const value = reply.value;
  if (!value || typeof value !== 'object') return null;
  return normalizeConfig(value.config);
}

function payloadOf(values) {
  return Object.fromEntries(FIELDS.map((item) => [item.key, Number(values[item.key])]));
}

function draftMatchesConfig(draft, config) {
  if (!draft || !config) return false;
  return FIELDS.every((item) => parseFieldValue(draft[item.key], item) === config[item.key]);
}

function toneColor(tone) {
  if (tone === 'warn') return COLORS.warning;
  if (tone === 'error') return COLORS.danger;
  if (tone === 'success') return COLORS.success;
  return COLORS.faint;
}

function buttonStyle(primary, disabled) {
  return {
    appearance: 'none',
    fontFamily: 'inherit',
    fontSize: 11.5,
    lineHeight: 1.45,
    padding: '4px 10px',
    borderRadius: 'var(--dsw-radius-sm)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    whiteSpace: 'nowrap',
    border: `1px solid ${primary && !disabled ? COLORS.accent : COLORS.borderStrong}`,
    background: primary && !disabled ? COLORS.fill : COLORS.soft,
    color: primary && !disabled ? COLORS.onAccent : COLORS.text,
    fontWeight: primary && !disabled ? 650 : 400,
    opacity: disabled ? 0.42 : 1,
  };
}

function fieldView(item, form, errors, disabled, onChange) {
  const error = errors[item.key];
  const id = `focus-${item.key}`;
  const rangeId = `${id}-range`;
  const unitId = `${id}-unit`;
  const hintId = `focus-${item.hint ?? 'threshold'}-hint`;
  const describedBy = `${rangeId} ${unitId} ${hintId}${error ? ' focus-status-text' : ''}`;
  return h(
    'div',
    { key: item.key, style: field },
    h(
      'div',
      { style: fieldHead },
      h('label', { htmlFor: id, style: fieldName }, item.label),
      h('span', { id: rangeId, style: fieldRange }, item.key === 'comfortTokens' ? '填 0 关闭' : `${item.min}–${item.max}`),
    ),
    h(
      'div',
      {
        className: 'lpipe-focus-control',
        'data-invalid': error ? 'true' : undefined,
        style: error ? invalidControl : control,
      },
      h('input', {
        id,
        type: 'text',
        inputMode: item.step ? 'decimal' : 'numeric',
        autoComplete: 'off',
        spellCheck: false,
        'aria-invalid': Boolean(error),
        'aria-describedby': describedBy,
        value: form?.[item.key] == null ? '' : form[item.key],
        disabled,
        style: input,
        onChange: (event) => onChange(item.key, event.target.value),
      }),
      h('span', { id: unitId, style: suffix }, item.unit),
    ),
  );
}

function scopeSwitch(key, on, hint, busy, onToggle) {
  const hintId = `focus-${key}-hint`;
  return h('div', { style: scopeRow },
    h('div', { style: { minWidth: 0 } },
      h('div', { style: scopeTitle }, SCOPE_LABELS[key]),
      h('div', { id: hintId, style: scopeHint }, hint),
    ),
    h('button', {
      type: 'button', role: 'switch', 'aria-label': SCOPE_LABELS[key], 'aria-describedby': hintId,
      'aria-checked': on, disabled: busy, style: switchTrackStyle(on, busy), onClick: () => onToggle(key),
    }, h('span', { 'aria-hidden': 'true', style: switchThumbStyle(on) })),
  );
}

function protectionView(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  return h('details', { style: { ...desc, margin: '8px 0 12px' } },
    h('summary', { style: { cursor: 'pointer', paddingBlock: 4, color: COLORS.text } }, `查看各供应商的保护时长（${rows.length}）`),
    h('dl', { style: { ...grid, margin: '6px 0 0', gap: '4px 12px' } },
      rows.map(({ provider, minutes }) => h('div', {
        key: provider,
        style: { display: 'flex', justifyContent: 'space-between', gap: 8, borderBottom: `1px solid ${COLORS.border}`, paddingBlock: 4 },
      },
      h('dt', { style: { overflowWrap: 'anywhere', minWidth: 0 } }, provider),
      h('dd', { style: { margin: 0, flex: 'none', fontVariantNumeric: 'tabular-nums', color: COLORS.text } },
        minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`),
      )),
    ),
  );
}

function FocusForm({
  allSessions,
  includeSubagents,
  scopeSaving,
  form,
  defaults,
  protection,
  errors,
  saving,
  dirty,
  statusText,
  statusTone,
  onToggleScope,
  onChange,
  onReset,
  onRevert,
  onSave,
}) {
  const hasErrors = Object.keys(errors || {}).length > 0;
  const scopeBusy = Boolean(scopeSaving || saving);
  const canSave = dirty && !hasErrors && !scopeBusy;
  const canRevert = dirty && !saving;
  const isAtDefault = Boolean(defaults && draftMatchesConfig(form, defaults));
  const canReset = Boolean(defaults) && !isAtDefault && !saving;
  const renderField = key => fieldView(FIELDS.find(item => item.key === key), form, errors, saving, onChange);

  return h(
    'div',
    null,
    h('p', { style: desc }, '模型直接保留影响后续回复的内容。其他经历留下名称，需要时再回读原话。'),
    scopeSwitch('allSessions', allSessions, '关闭时仅选中绑定的 LP 主会话；开启时选中所有顶层对话。', scopeBusy, onToggleScope),
    scopeSwitch('includeSubagents', includeSubagents, '仅对所选顶层对话下的子智能体生效。每个子智能体独立整理自己的上下文。', scopeBusy, onToggleScope),
    h('div', { style: { ...grid, alignItems: 'center' } },
      renderField('idleMinutes'),
      h('div', { id: 'focus-idle-hint', style: { ...scopeHint, color: COLORS.muted } }, '根据缓存命中情况，为每个供应商单独调整保护时长。闲置超过这段时间，下次请求前才考虑合并旧记忆。'),
    ),
    protectionView(protection),
    h('div', { style: { ...grid, alignItems: 'center' } },
      renderField('comfortTokens'),
      h('div', { id: 'focus-comfort-hint', style: { ...scopeHint, color: COLORS.muted } }, '琐事积累到这里时，提醒模型考虑等效。当前工作仍需大量上下文时可以暂缓，等不再需要时再考虑。'),
    ),
    h('p', { id: 'focus-threshold-hint', style: { ...desc, margin: '12px 0 0' } }, '百分比以 DSH 自动压缩预算为准。即使已有舒适提醒，到整理线仍会提醒尽快等效；到紧迫线则先等效再继续。'),
    h('div', { style: grid }, renderField('nudgePercent'), renderField('pressurePercent')),
    h('div', { style: { ...grid, alignItems: 'center' } },
      renderField('targetPercent'),
      h('div', { id: 'focus-target-hint', style: { ...scopeHint, color: COLORS.muted } }, '达到 DSH 自动压缩线（100%）时，先尝试清理旧版本、收起原话和精简目录。目标须低于整理提醒线，按 0.5% 递增。'),
    ),
    h('div', { style: { ...grid, alignItems: 'center' } },
      renderField('imageLimit'),
      h('div', { id: 'focus-image-hint', style: { ...scopeHint, color: COLORS.muted } }, '按当前可见的图片张数提醒。可以单独整理图片，不折叠文字对话。'),
    ),
    h(
      'div',
      { style: foot },
      h(
        'div',
        { style: { ...statusRow, color: toneColor(statusTone) }, role: 'status', 'aria-live': 'polite' },
        h('span', { 'aria-hidden': 'true', style: { ...dot, background: toneColor(statusTone) } }),
        h('span', { id: 'focus-status-text' }, statusText),
      ),
      h(
        'div',
        { style: actions },
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle(false, !canReset),
            disabled: !canReset,
            onClick: onReset,
            title: '将草稿填入默认值，保存后生效',
          },
          '恢复默认',
        ),
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle(false, !canRevert),
            disabled: !canRevert,
            onClick: onRevert,
          },
          '撤回',
        ),
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle(true, !canSave),
            disabled: !canSave,
            onClick: onSave,
          },
          saving ? '保存中…' : '保存',
        ),
      ),
    ),
  );
}

function LoadingView() {
  return h(
    'div',
    { style: { padding: '16px 8px 14px', textAlign: 'center', color: COLORS.muted } },
    h('div', {
      className: 'lpipe-focus-spin',
      style: {
        width: 16,
        height: 16,
        margin: '0 auto 8px',
        borderRadius: 999,
        border: `2px solid ${COLORS.borderStrong}`,
        borderTopColor: COLORS.accent,
      },
    }),
    h('div', { style: { fontSize: 12.5, fontWeight: 600, color: COLORS.text } }, '正在读取聚焦管线配置…'),
  );
}

function LoadErrorView({ message, onRetry }) {
  return h(
    'div',
    { style: { padding: '8px 2px 4px' } },
    h(
      'div',
      { role: 'alert', style: { fontSize: 11, lineHeight: 1.55, color: COLORS.danger, marginBottom: 10 } },
      message || '配置文件 life-focus/config.json 无法读取或格式损坏；已保留原文件未覆盖，请修复后重试。',
    ),
    h(
      'button',
      { type: 'button', style: buttonStyle(false, false), onClick: onRetry },
      '重试读取',
    ),
  );
}

function FocusSettingsPanel({ rpcCall }) {
  // Keep state indices explicit for cross-pipeline save-button tests:
  // s[0]: committed config | null
  // s[1]: draft display strings | null
  // s[2]: loading boolean
  // s[3]: loadError string
  // s[4]: saving boolean
  // s[5]: saved feedback { tone, text } | null
  // s[6]: reloadKey number
  // s[7]: defaults config | null
  const [committed, setCommitted] = React.useState(null);
  const [form, setForm] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(null);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [defaults, setDefaults] = React.useState(DEFAULT_VALUES);
  const [scopeSaving, setScopeSaving] = React.useState(false);
  const [protection, setProtection] = React.useState([]);
  const alive = React.useRef(true);
  const generation = React.useRef(0);

  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  React.useEffect(() => {
    let current = true;
    setLoading(true);
    setLoadError('');
    setSaved(null);
    Promise.resolve()
      .then(() => rpcCall('focus.config', {}))
      .then((reply) => {
        if (!current) return;
        const config = configOf(reply);
        if (!config) {
          setLoading(false);
          setLoadError(
            reply?.ok === false
              ? (reply?.error?.message || '读取聚焦管线配置失败。')
              : '宿主返回的聚焦配置格式不正确，已按读取失败保护处理。',
          );
          return;
        }
        setCommitted(config);
        setForm(displayValues(config));
        setDefaults(normalizeConfig(reply?.value?.defaults) || DEFAULT_VALUES);
        setProtection(reply.value.protection);
        setLoading(false);
      })
      .catch((error) => {
        if (!current) return;
        setLoading(false);
        setLoadError(String(error?.message || error));
      });
    return () => {
      current = false;
    };
  }, [rpcCall, reloadKey]);

  const draft = form ? validateDraft(form) : { values: DEFAULT_VALUES, errors: {} };
  const dirty = Boolean(form && committed && !draftMatchesConfig(form, committed));
  const firstError = FIELDS.map((item) => draft.errors[item.key]).find(Boolean) || '';

  let statusTone = 'muted';
  let statusText = '当前与已保存配置一致，下次请求装配生效。';
  if (firstError) {
    statusTone = 'error';
    statusText = saved?.tone === 'error' ? `${saved.text} ${firstError}` : firstError;
  } else if (saving || scopeSaving) {
    statusTone = 'muted';
    statusText = '保存中…';
  } else if (saved?.tone === 'error') {
    statusTone = 'error';
    statusText = saved.text;
  } else if (saved?.text) {
    statusTone = saved.tone || 'muted';
    statusText = saved.text;
  } else if (dirty) {
    statusTone = 'warn';
    statusText = '有未保存改动；保存后下次请求装配生效。';
  } else if (
    committed
    && defaults
    && Object.keys(SCOPE_LABELS).every((key) => committed[key] === defaults[key])
    && FIELDS.every((item) => committed[item.key] === defaults[item.key])
  ) {
    statusText = '全部为默认值，下次请求装配生效。';
  }

  const toggleScope = (key) => {
    if (!committed || saving || scopeSaving) return;
    const previous = committed[key];
    const nextScope = !previous;
    setCommitted((prev) => (prev ? { ...prev, [key]: nextScope } : prev));
    setScopeSaving(true);
    setSaved({ tone: 'muted', text: '保存中…' });
    Promise.resolve()
      .then(() => rpcCall('focus.config.save', { [key]: nextScope }))
      .then((reply) => {
        if (!alive.current) return;
        const next = configOf(reply);
        if (!next || next[key] !== nextScope) {
          setCommitted((prev) => (prev ? { ...prev, [key]: previous } : prev));
          setSaved({ tone: 'error', text: `切换失败（${SCOPE_LABELS[key]}）：${reply?.error?.message || '响应异常'}。` });
          return;
        }
        setCommitted(next);
        setProtection(reply.value.protection);
        setSaved({
          tone: 'success',
          text: `已${next[key] ? '开启' : '关闭'}「${SCOPE_LABELS[key]}」。`,
        });
      })
      .catch((error) => {
        if (!alive.current) return;
        setCommitted((prev) => (prev ? { ...prev, [key]: previous } : prev));
        setSaved({ tone: 'error', text: `切换失败（${SCOPE_LABELS[key]}）：${String(error?.message || error)}。` });
      })
      .finally(() => {
        if (alive.current) setScopeSaving(false);
      });
  };

  const change = (key, value) => {
    generation.current += 1;
    setForm((prev) => ({ ...(prev || displayValues(committed || DEFAULT_VALUES)), [key]: value }));
    setSaved(null);
  };

  const reset = () => {
    if (!defaults || saving) return;
    generation.current += 1;
    setForm(displayValues(defaults));
    setSaved(null);
  };

  const revert = () => {
    if (!committed || saving) return;
    generation.current += 1;
    setForm(displayValues(committed));
    setSaved(null);
  };

  const save = () => {
    if (!form || saving || scopeSaving || !dirty || firstError) return;
    const gen = generation.current;
    setSaving(true);
    setSaved({ tone: 'muted', text: '保存中…' });
    Promise.resolve()
      .then(() => rpcCall('focus.config.save', payloadOf(draft.values)))
      .then((reply) => {
        if (!alive.current) return;
        if (!reply || reply.ok === false) {
          setSaved({ tone: 'error', text: `保存失败：${reply?.error?.message || '未知原因'}；草稿已保留。` });
          return;
        }
        const next = configOf(reply);
        if (!next) {
          setSaved({ tone: 'error', text: '保存返回的配置格式异常，草稿已保留；可重试。' });
          return;
        }
        setCommitted(next);
        setProtection(reply.value.protection);
        if (generation.current === gen) {
          setForm(displayValues(next));
        }
        setSaved({ tone: 'success', text: '已保存，下次请求装配生效。' });
      })
      .catch((error) => {
        if (!alive.current) return;
        setSaved({ tone: 'error', text: `保存失败：${String(error?.message || error)}；草稿已保留。` });
      })
      .finally(() => {
        if (alive.current) setSaving(false);
      });
  };

  const allSessionsOn = Boolean(committed?.allSessions);
  const scopeSummary = `${allSessionsOn ? '所有顶层对话' : 'LP 主会话'}${committed?.includeSubagents ? '及其子智能体' : ''}`;
  const header = h(
    'div',
    { style: head },
    h(
      'div',
      { style: titleWrap },
      h('h3', { style: { margin: 0, fontSize: 15, fontWeight: 600, color: COLORS.text } }, 'Lpipe Focus'),
      h('span', { style: badge }, '聚焦管线'),
    ),
    h(
      'span',
      { style: { marginLeft: 'auto', fontSize: 10.5, color: COLORS.faint } },
      committed ? `工作记忆 · ${scopeSummary}` : '工作记忆',
    ),
  );

  return h(
    'section',
    null,
    h('style', null, FOCUS_STYLE_CSS),
    header,
    h(
      'div',
      { style: card },
      loading
        ? LoadingView()
        : loadError
          ? LoadErrorView({ message: loadError, onRetry: () => setReloadKey((k) => k + 1) })
          : FocusForm({
            allSessions: allSessionsOn,
            includeSubagents: committed?.includeSubagents,
            scopeSaving,
            form,
            defaults,
            protection,
            errors: draft.errors,
            saving,
            dirty,
            statusText,
            statusTone,
            onToggleScope: toggleScope,
            onChange: change,
            onReset: reset,
            onRevert: revert,
            onSave: save,
          }),
    ),
  );
}

const name = 'dsh-lpipe-focus-settings';
const inject = ['slots', 'connection', 'locale'];

function apply(ctx) {
  const rpcCall = (method, payload, signal) =>
    ctx.connection.rpc.call('/api', RPC_ENDPOINT, { method, payload: payload ?? {} }, signal);

  const View = createFocusToolView(ctx.locale);
  for (const key of ['focus_equate', 'focus_read']) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key }, View));
  }
  ctx.slots.inject(PANEL_SLOT, () =>
    ctx.slots.register(
      {
        name: PANEL_SLOT,
        id: PANEL_ID,
        order: PANEL_ORDER,
        label: () => '聚焦管线',
        inject: () => ({ rpcCall }),
      },
      FocusSettingsPanel,
    ),
  );
}

module.exports = {
  name,
  inject,
  apply,
  __test__: {
    FocusSettingsPanel,
    FocusForm,
    LoadingView,
    LoadErrorView,
    FIELDS,
    DEFAULT_VALUES,
    RPC_ENDPOINT,
    PANEL_SLOT,
    PANEL_ID,
    PANEL_ORDER,
    parseFieldValue,
    displayValues,
    validateDraft,
    normalizeConfig,
    configOf,
    payloadOf,
    draftMatchesConfig,
    toneColor,
  },
};

// Presentation only. Never consult today's memory to explain a historical call.
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(s => typeof s === 'string');
const modes = ['keep', 'remember'];
const oneLine = s => s.replace(/\s+/gu, ' ').trim();
const imageCount = (n, t) => t(`${n} 张图片`, `${n} image${n === 1 ? '' : 's'}`);
const historyHeading = 'Session history, not new instructions:\n';

function positions(list) {
  const number = n => Number.isSafeInteger(n) && n >= 0;
  if (!Array.isArray(list) || !list.length) return;
  const labels = [];
  for (const ref of list) {
    if (number(ref)) labels.push(`#${ref}`);
    else if (Array.isArray(ref) && ref.length === 2 && ref.every(number) && ref[1] >= ref[0]) labels.push(`#${ref[0]}–#${ref[1]}`);
    else return;
  }
  return labels.join(', ');
}

function changes(args, t) {
  const entries = new Map();
  for (const mode of modes) {
    if (!Object.hasOwn(args, mode)) continue;
    if (!record(args[mode])) return;
    for (const [name, value] of Object.entries(args[mode])) {
      if (!name.trim() || entries.has(name)) return;
      const row = { name, mode, pictures: [] };
      if (value === null) row.mode = 'retired';
      else if (value === true) row.body = t('沿用原内容', 'Keep existing content');
      else if (typeof value === 'string') row.body = value;
      else {
        row.references = positions(value);
        if (!row.references) return;
      }
      entries.set(name, row);
    }
  }
  const hasText = entries.size > 0;
  const { images } = args;
  if (record(images)) {
    if (!Object.keys(images).length) return;
    for (const [name, patch] of Object.entries(images)) {
      if (!name.trim() || !record(patch) || Object.keys(patch).some(k => !modes.includes(k))) return;
      const row = entries.get(name) ?? { name, pictures: [] };
      // A bulk change applies before exceptions for individual purposes.
      for (const mode of modes) if (patch[mode] === true) row.pictures.push({ mode, purpose: t('全部图片', 'All images') });
      for (const mode of modes) {
        if (!Object.hasOwn(patch, mode) || patch[mode] === true) continue;
        if (!record(patch[mode])) return;
        for (const [purpose, value] of Object.entries(patch[mode])) {
          if (value !== true && value !== null && typeof value !== 'string') return;
          row.pictures.push({ purpose, mode: value === null ? 'retired' : mode, ref: typeof value === 'string' ? value : '' });
        }
      }
      if (!row.pictures.length) return;
      entries.set(name, row);
    }
  } else if (images !== undefined && !strings(images)) return;
  const selection = Array.isArray(images) ? images : undefined;
  if (!entries.size && !selection && (args.prepare || Object.keys(args).some(k => k !== 'prepare'))) return;
  const action = args.prepare ? 'prepare' : !hasText && images !== undefined ? 'images' : 'fold';
  const title = action === 'prepare' ? t('等效预备', 'Register memories')
    : action === 'images' ? t('整理图片', 'Organize images') : t('正式等效', 'Fold context');
  const summary = entries.size ? entries.keys().next().value : selection
    ? selection.length ? imageCount(selection.length, t) : t('收起全部图片', 'Hide all images')
    : t('沿用预备内容', 'Use registered changes');
  return { action, title, summary, rows: [...entries.values()], selection };
}

function recallRequest(args, t) {
  const keys = Object.keys(args).filter(k => k !== 'images');
  if (keys.length > 1) return;
  const action = keys[0] ?? 'directory';
  const { memory, query, seq, images } = args;
  const names = typeof memory === 'string' ? [memory] : memory;
  if (images !== undefined && (!['memory', 'seq'].includes(action) || (typeof images !== 'boolean' &&
      !(action === 'memory' && names?.length === 1 && strings(images) && images.length)))) return;
  if (action === 'memory' && strings(names) && names.length) {
    return { action, title: t('回忆', 'Recall'), summary: names[0], names: [...new Set(names)], images };
  }
  if (action === 'seq') {
    const summary = positions(seq);
    if (summary) return { action, title: t('回看原话', 'Read originals'), summary, images };
  }
  if (action === 'query' && typeof query === 'string') return { action, title: t('搜索经历', 'Search history'), summary: query };
  if (action === 'cursor' && typeof args.cursor === 'string') return { action, title: t('继续回忆', 'Continue recall') };
  if (!keys.length && images === undefined) return { action, title: t('记忆目录', 'Memory index') };
}

function requestModel(tool, raw, t) {
  if (typeof raw !== 'string') return;
  let args;
  try { args = JSON.parse(raw); } catch { return; }
  if (!record(args)) return;
  if (tool === 'focus_read') return recallRequest(args, t);
  if (Object.keys(args).some(k => !['prepare', 'images', ...modes].includes(k)) ||
      (args.prepare !== undefined && typeof args.prepare !== 'boolean')) return;
  return changes(args, t);
}

function focusCallModel({ toolName, phase, block }, t) {
  const read = toolName === 'focus_read';
  const title = read ? t('回忆', 'Recall') : t('整理记忆', 'Organize memories');
  if (phase === 'preparing') {
    // Streamed args are a live reader. Don't infer an empty fold from a partial object.
    const preparing = !read && block.args?.value?.('prepare') === true;
    return { title: preparing ? t('等效预备', 'Register memories') : title,
      action: preparing ? 'prepare' : read ? 'memory' : 'fold', state: 'preparing', status: t('准备中', 'Preparing') };
  }
  const done = phase === 'result';
  const input = done ? block.call?.argsRaw : block.argsRaw;
  const raw = typeof input === 'string' ? input : undefined;
  const model = requestModel(toolName, raw, t) ?? { title, action: 'raw', summary: toolName };
  const content = done && Array.isArray(block.content) ? block.content : [];
  const output = content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
  const attachments = content.filter(b => b?.type === 'image' && typeof b.attachment?.attachmentId === 'string' && b.attachment.attachmentId).map(b => b.attachment);
  const count = model.rows?.length ?? model.names?.length ?? 0;
  const state = !done ? 'running' : block.error?.code === 'interrupted' || block.meta?.stopped === true ? 'stopped'
    : block.isError || block.error ? 'error' : 'ok';
  const result = { ...model, state, raw, output, attachments, count, caption: oneLine(model.summary ?? '') };
  if (state === 'running') result.status = t('进行中', 'Running');
  else if (state !== 'ok') {
    result.status = state === 'stopped' ? t('已停止', 'Stopped') : t('失败', 'Failed');
    result.problem = output || (typeof block.error?.reason === 'string' && block.error.reason) || result.status;
  } else if (read) {
    if (attachments.length) result.status = imageCount(attachments.length, t);
    else if (output === historyHeading + '(none)') result.status = t('无记录', 'No records');
    else if (model.images) result.status = t('未附图', 'No images attached');
  } else if (model.action === 'prepare' && output === 'Registered for the next fold.') {
    result.status = t('已登记', 'Registered');
    result.note = t('下次正式等效时带入。当前对话和图片不变。', 'For the next fold. The conversation and visible images are unchanged.');
  } else if (model.action === 'images' && output === 'Updated image selection.') {
    result.note = t('只整理图片，不折叠对话。', 'Only the image selection changes. The conversation stays intact.');
  } else if (model.action === 'fold') {
    // The receipt counts prior registrations and implicit image changes too.
    // A successful call precedes surface replacement, so never claim it landed.
    const total = Number(/^Updated (\d+) working memory entries\.$/u.exec(output)?.[1]);
    if (Number.isSafeInteger(total) && total >= count) {
      result.total = total;
      if (total === 0) result.note = t('本次只带入预备的选图。', 'Only the registered image selection is included.');
      else if (total > count) {
        const source = model.selection ? t('预备或图片调整', 'registrations or image changes') : t('预备', 'registrations');
        result.note = count
          ? t(`本次指定 ${count} 项，另有 ${total - count} 项来自${source}。`, `${count} specified here, plus ${total - count} from ${source}.`)
          : t(`本次带入 ${total} 项预备。`, `Includes ${total} registered ${total === 1 ? 'entry' : 'entries'}.`);
      }
    }
  }
  return result;
}

// Only unpack the known envelope. A recalled message may itself contain fences,
// apparent tool receipts, or messages from a different role: never parse its body.
function recallRows(action, output, t) {
  if (!output.startsWith(historyHeading)) return [{ text: output }];
  const body = output.slice(historyHeading.length);
  if (body === '(none)') return [{ text: t('没有找到相关记录。', 'No matching records.') }];
  const rows = [];
  let at = 0;
  while (at < body.length) {
    const lineEnd = body.indexOf('\n', at);
    const line = body.slice(at, lineEnd < 0 ? undefined : lineEnd);
    const rest = lineEnd < 0 ? body.length : lineEnd + 1;
    if (action === 'directory' || (action === 'memory' && !at)) {
      const match = /^(".*") \((keep|remember|retired)\)( \[prepared\])?(?: · images: (\d+))?$/u.exec(line);
      if (!match) break;
      let name;
      try { name = JSON.parse(match[1]); } catch { break; }
      rows.push({ name, mode: match[2], prepared: !!match[3], images: Number(match[4] ?? 0) });
      at = rest;
      continue;
    }
    if (action === 'seq' && /^(?:Skipped #\d+:|Image #\d+\.\d+:)/u.test(line)) {
      const image = /^Image (#\d+\.\d+): attached (\d+)\.$/u.exec(line);
      rows.push(image ? { source: image[1], index: image[2] } : { text: line });
      at = rest;
      continue;
    }
    if (action !== 'seq' && action !== 'query') break;
    const speech = /^(user|assistant) #(\d+)$/u.exec(line);
    const start = body.indexOf('\n', rest);
    const fence = body.slice(rest, start);
    if (!speech || start < 0 || !/^`{3,}$/u.test(fence)) break;
    const end = body.indexOf(`\n${fence}`, start + 1);
    const next = end + 1 + fence.length;
    if (end < 0 || (next !== body.length && body[next] !== '\n')) break;
    rows.push({ name: speech[1] === 'user' ? t('用户', 'User') : t('助手', 'Assistant'),
      seq: `#${speech[2]}`, text: body.slice(start + 1, end) });
    at = next + 1;
  }
  if (at < body.length) rows.push({ text: body.slice(at) });
  return rows;
}

// Atomic call views. DSH owns call pairing, the enclosing turn and its disclosure reset.
function createFocusToolView(locale) {
  const t = (zh, en) => locale.resolveText?.({ zh, en }) ?? (locale.getLocale().active === 'zh' ? zh : en);
  const subscribe = notify => locale.subscribe(notify);
  const snapshot = () => locale.getSnapshot();

  /* Lucide: bookmark-plus, layers, images, book-open, search, history, chevron-right.
   * https://github.com/lucide-icons/lucide/blob/main/LICENSE
   * ISC License
   * Copyright (c) 2026 Lucide Icons and Contributors
   *
   * Permission to use, copy, modify, and/or distribute this software for any
   * purpose with or without fee is hereby granted, provided that the above
   * copyright notice and this permission notice appear in all copies.
   *
   * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
   * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
   * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
   * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
   * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
   * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
   * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
   *
   * Feather-derived icons (search, chevron-right): The MIT License (MIT)
   * Copyright (c) 2013-present Cole Bemis
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE.
   */
  const paths = {
    prepare: 'M12 7v6m3-3H9m8-7a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z',
    fold: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12 M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17',
    images: 'm22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16 M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2',
    memory: 'M12 7v14m-9-3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4a4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3a3 3 0 0 0-3-3z',
    query: 'm21 21-4.34-4.34',
    seq: 'M3 12a9 9 0 1 0 9-9a9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5m4-1v5l4 2',
    arrow: 'm9 18 6-6-6-6',
  };
  function glyph(kind) {
    return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', strokeWidth: 2, stroke: 'currentColor',
      fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: paths[kind] ?? paths.memory }),
    kind === 'query' && h('circle', { cx: 11, cy: 11, r: 8 }),
    kind === 'images' && h('circle', { cx: 13, cy: 7, r: 1, fill: 'currentColor' }),
    kind === 'images' && h('rect', { width: 14, height: 14, x: 8, y: 2, rx: 2 }));
  }

  function modeLabel(mode, picture = false) {
    if (mode === 'retired') return picture ? t('解除关联', 'Unlink') : t('退出记忆', 'Retire');
    if (mode === 'keep') return picture ? t('展示', 'Show') : t('直接保留', 'In view');
    return t('按需回忆', 'On recall');
  }

  function Memory({ row }) {
    return h('li', { className: 'lpf-entry' },
      h('div', { className: 'lpf-line' },
        h('bdi', { className: 'lpf-name' }, row.name),
        row.mode && h('span', { className: 'lpf-mode', 'data-mode': row.mode }, modeLabel(row.mode))),
      row.body && h('div', { className: 'lpf-text', dir: 'auto' }, row.body),
      row.references && h('div', { className: 'lpf-links' }, t('引用', 'References'), ' ', row.references),
      row.pictures.map(({ mode, purpose, ref }, i) => h('div', { className: 'lpf-line lpf-picture', key: i },
        glyph('images'), h('bdi', null, purpose), h('span', { className: 'lpf-mode', 'data-mode': mode }, modeLabel(mode, true)),
        ref && h('code', null, ref))));
  }

  function ChangeList({ model }) {
    const { rows, selection, note } = model;
    return h(React.Fragment, null,
      rows.length > 0 && h('ul', { className: 'lpf-list' }, rows.map(row => h(Memory, { key: row.name, row }))),
      selection && h('div', { className: 'lpf-entry' }, selection.length
        ? h(React.Fragment, null, h('span', { className: 'lpf-name' }, t('展示这些图片', 'Show these images')),
          h('div', { className: 'lpf-links' }, selection.join(' · '))) : t('收起全部图片，保留原附件。', 'Hide all images without removing attachments.')),
      !rows.length && !selection && !note && h('div', { className: 'lpf-entry' }, t('使用已登记的预备内容进行等效。', 'Fold using the registered changes.')),
      note && h('div', { className: 'lpf-note' }, note));
  }

  function Recall({ model }) {
    const { names, summary, action, images, output, state } = model;
    const target = names?.join(t('、', ', ')) ?? summary;
    const rows = state === 'ok' ? recallRows(action, output, t) : [];
    const showTarget = target && !(names?.length === 1 && rows[0]?.name === target)
      && !(action === 'seq' && rows[0]?.seq === target);
    const showRequest = showTarget || (images && !(images === true && model.attachments.length));
    return h(React.Fragment, null,
      showRequest && h('div', { className: 'lpf-request' },
        showTarget && h('bdi', { className: 'lpf-name' }, target),
        images && h('span', null, images === true ? t('请求查看图片', 'Images requested') : t('请求查看：', 'Requested images: ') + images.join(' · '))),
      rows.map((row, i) => h('div', { className: 'lpf-passage', key: i },
        row.source && h('div', { className: 'lpf-line lpf-picture' }, glyph('images'),
          t(`原图 ${row.source} · 附图 #${row.index}`, `Source ${row.source} · Image #${row.index}`)),
        row.name && h('div', { className: 'lpf-line' },
          h('bdi', { className: 'lpf-name' }, row.name),
          row.seq && h('span', { className: 'lpf-links' }, row.seq),
          row.mode && h('span', { className: 'lpf-mode', 'data-mode': row.mode }, modeLabel(row.mode)),
          row.prepared && h('span', null, t('已预备', 'Registered')),
          row.images > 0 && h('span', null, imageCount(row.images, t))),
        row.text && h('div', { className: 'lpf-text', dir: 'auto' }, row.text))));
  }

  // Mount only inside the expanded call. Never resolve user-typed image IDs or
  // construct private URLs. The authenticated loader owns its returned URL.
  function Picture({ attachment, loadImage, index }) {
    const [result, setResult] = React.useState(null);
    const [large, setLarge] = React.useState(false);
    React.useEffect(() => {
      let live = true;
      const finish = src => { if (live) setResult({ attachment, loadImage, src: typeof src === 'string' ? src : '' }); };
      Promise.resolve().then(() => loadImage(attachment)).then(finish, () => finish(''));
      return () => { live = false; };
    }, [attachment, loadImage]);
    const ready = result?.attachment === attachment && result.loadImage === loadImage;
    const alt = typeof attachment.name === 'string' && attachment.name || t(`回忆图片 ${index + 1}`, `Recalled image ${index + 1}`);
    if (!ready || !result.src) return h('span', { className: 'lpf-unavailable' },
      alt, ' · ', ready ? t('图片不可用', 'Unavailable') : t('载入中', 'Loading'));
    return h('button', { type: 'button', className: 'lpf-photo', 'aria-pressed': large,
      'aria-label': `${large ? t('缩小', 'Shrink') : t('放大', 'Enlarge')} · ${alt}`, onClick: () => setLarge(!large) },
    h('img', { alt, src: result.src, decoding: 'async', onError: () => setResult({ attachment, loadImage, src: '' }) }),
    h('span', { 'aria-hidden': true }, `#${index + 1}`));
  }

  function RawRecord({ model, toolName }) {
    const rawOnly = model.action === 'raw';
    const [open, setOpen] = React.useState(rawOnly);
    return h('details', { className: 'lpf-record', open, onToggle: e => setOpen(e.currentTarget.open) },
      h('summary', null, t('原始记录', 'Raw record'), ' · ', toolName),
      open && h('div', null,
        h('div', { className: 'lpf-code-label' }, t('输入', 'Input')),
        h('pre', { tabIndex: 0 }, model.raw || t('无可用参数', 'Arguments unavailable')),
        model.output && h(React.Fragment, null, h('div', { className: 'lpf-code-label' }, t('输出', 'Output')), h('pre', { tabIndex: 0 }, model.output)),
        model.attachments.map((ref, i) => h('pre', { key: i, tabIndex: 0 }, JSON.stringify(ref, null, 2)))));
  }

  return function FocusToolView({ phase, toolName, block, useDisclosure, inspect, loadImage }) {
    const { expanded, toggle } = useDisclosure();
    const bodyId = React.useId();
    const language = React.useSyncExternalStore(subscribe, snapshot);
    const preparing = phase === 'preparing';
    const model = React.useMemo(() => preparing ? null : focusCallModel({ phase, toolName, block }, t),
      [phase, toolName, block, language]) ?? focusCallModel({ phase, toolName, block }, t);
    const { title, action, caption, state, status, count, total } = model;
    const more = total > 0 && (total > 1 || !count) ? t(`共 ${total} 项`, `${total} total`)
      : count > 1 ? t(`等 ${count} 项`, `+${count - 1}`) : '';
    const opened = !preparing && expanded;
    return h('section', { className: 'lpf-call', 'data-state': state },
      h('style', null, FOCUS_TOOL_CSS),
      h(preparing ? 'div' : 'button', { className: 'lpf-head', ...(!preparing && {
        type: 'button', onClick: toggle, 'aria-expanded': opened, 'aria-controls': bodyId,
      }) },
      glyph(action), h('span', { className: 'lpf-title' }, title),
      caption && h('span', { className: 'lpf-topic' },
        h('bdi', { className: 'lpf-caption', title: caption }, caption),
        more && h('span', { className: 'lpf-count' }, more)),
      status && h('span', { className: 'lpf-status' }, status),
      !preparing && h('span', { className: 'lpf-chevron' }, glyph('arrow'))),
      h('span', { className: 'lpf-live', role: 'status' }, `${title} · ${status || t('工具已返回', 'Tool returned')}`),
      !preparing && h('div', { id: bodyId, className: 'lpf-body', hidden: !opened }, opened && h(React.Fragment, null,
        model.problem && h('div', { className: 'lpf-problem', tabIndex: 0 }, model.problem),
        action !== 'raw' && h('div', { className: 'lpf-content', tabIndex: 0, role: 'group', 'aria-label': title },
          toolName === 'focus_read' ? h(Recall, { model }) : h(ChangeList, { model })),
        model.attachments.length > 0 && h('div', { className: 'lpf-gallery' }, model.attachments.map((attachment, index) =>
          h(Picture, { key: `${attachment.attachmentId}:${index}`, attachment, index, loadImage }))),
        h('div', { className: 'lpf-bottom' }, h(RawRecord, { model, toolName }),
          inspect && h('button', { type: 'button', className: 'lpf-inspect', onClick: () => inspect() }, t('查看轨迹', 'Inspect'))))));
  };
}

const FOCUS_TOOL_CSS = "/* Keep the collapsed row on the host tool baseline. Only opened entries use a surface. */\n.lpf-call {\n  --lpf-ink: var(--dsw-alias-label-primary);\n  --lpf-muted: var(--dsw-alias-label-secondary);\n  --lpf-seam: var(--dsw-alias-border-l1);\n  --lpf-accent: color-mix(in srgb, var(--dsw-alias-brand-primary) 64%, var(--lpf-ink));\n  --lpf-size: var(--dsh-content-font-size-secondary, 13px);\n  --lpf-line: calc(24px + var(--dsh-content-font-delta, 0px));\n  --lpf-glyph: calc(14px + var(--dsh-content-font-delta, 0px));\n  min-width: 0; color: var(--lpf-muted); font: inherit; font-size: var(--lpf-size);\n  line-height: 1.55; overflow-wrap: anywhere; container: lpf / inline-size; width: 100%;\n}\n.lpf-call *, .lpf-call *::before { box-sizing: border-box }\n.lpf-call svg { flex: none; width: 1.22em; height: 1.22em }\n.lpf-call button {\n  appearance: none; background: transparent; padding: 0; border: 0; margin: 0;\n  color: inherit; border-radius: 6px; font: inherit; text-align: start; cursor: pointer;\n}\n.lpf-call :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px }\n.lpf-live { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; white-space: nowrap }\n/* Match the Host's DisclosureRow: tertiary at rest, secondary on hover.\n   The open body has its own contrast; opening it doesn't brighten the header. */\n.lpf-call .lpf-head {\n  display: flex; align-items: center; gap: 6px; min-width: 0; width: 100%;\n  min-height: var(--lpf-line); padding-inline-end: 3px; font-weight: 400;\n  line-height: var(--lpf-line); white-space: nowrap; color: var(--dsw-alias-label-tertiary);\n}\n.lpf-head > svg { width: var(--lpf-glyph); height: var(--lpf-glyph); margin-inline: 1px }\n.lpf-title, .lpf-caption { min-width: 0; overflow: hidden; text-overflow: ellipsis }\n.lpf-title { flex: 0 0 auto; max-width: 49% }\n.lpf-topic { min-width: 0; display: flex; align-items: center; gap: 4px }\n.lpf-topic::before { content: ''; width: 2px; height: 2px; margin-inline: 2px 4px; border-radius: 50%; background: var(--dsw-alias-label-caption); flex: none }\n.lpf-status, .lpf-count { flex: none; font-variant-numeric: tabular-nums }\n.lpf-call[data-state=\"error\"] :is(.lpf-status, .lpf-problem) { color: var(--dsw-alias-state-error-primary) }\n.lpf-call[data-state=\"stopped\"] :is(.lpf-status, .lpf-problem) { color: var(--dsw-alias-state-warn-primary) }\n.lpf-chevron { display: flex; flex: none; font-size: .86em; margin-inline-start: -2px }\n.lpf-head[aria-expanded=\"true\"] .lpf-chevron { transform: rotate(90deg) }\n.lpf-body {\n  min-width: 0; max-width: 58em; margin: 5px 0 8px; margin-inline-start: calc(var(--lpf-glyph) + 8px);\n  border: 1px solid var(--lpf-seam); border-radius: var(--dsw-radius-lg, 10px);\n  background: var(--dsw-alias-bg-layer-1); container-type: inline-size;\n}\n.lpf-content, .lpf-problem { max-height: min(32em, 55vh); overflow: auto; scrollbar-width: thin }\n.lpf-content:empty { display: none }\n.lpf-list { margin: 0; padding: 0; list-style: none }\n.lpf-call .lpf-entry, .lpf-request, .lpf-problem { margin: 0; padding: 10px 14px }\n.lpf-entry + .lpf-entry, .lpf-list + .lpf-entry, .lpf-problem + .lpf-content { border-top: 1px solid var(--lpf-seam) }\n.lpf-line, .lpf-request { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px }\n.lpf-line > *, .lpf-request > * { max-width: 100%; min-width: 0 }\n.lpf-name { font-weight: 600; color: var(--lpf-ink) }\n.lpf-mode { font-size: .9em; display: inline-flex; align-items: center; gap: .4em }\n.lpf-mode::before { content: ''; width: .52em; height: .52em; border: 1px solid currentColor; border-radius: 50% }\n.lpf-mode[data-mode=\"keep\"] { color: var(--lpf-accent) }\n.lpf-mode[data-mode=\"keep\"]::before { background: currentColor }\n.lpf-mode[data-mode=\"retired\"]::before { height: 1px; border: 0; border-radius: 0; background: currentColor }\n.lpf-text, .lpf-problem { white-space: pre-wrap; line-height: 1.68; user-select: text }\n.lpf-text { color: var(--lpf-ink) }\n.lpf-entry .lpf-text, .lpf-entry .lpf-links, .lpf-picture { margin-top: 5px }\n.lpf-picture { font-size: .94em; gap: 4px 7px }\n.lpf-picture code, .lpf-links { font: inherit; font-variant-numeric: tabular-nums; color: var(--lpf-muted) }\n.lpf-request { background: color-mix(in srgb, var(--lpf-accent) 5%, transparent); border-bottom: 1px solid var(--lpf-seam) }\n.lpf-passage { padding: 4px 14px }\n.lpf-passage:first-child, .lpf-request + .lpf-passage { padding-top: 10px }\n.lpf-passage:last-child { padding-bottom: 10px }\n.lpf-passage .lpf-line + .lpf-text { border-inline-start: 2px solid var(--dsw-alias-border-l2); margin-top: 4px; padding-inline-start: 10px }\n.lpf-note { padding: 0 14px 9px; font-size: .93em }\n.lpf-note:first-child { padding-top: 9px; color: var(--lpf-ink); font-size: 1em }\n.lpf-bottom { display: flex; align-items: start; gap: 8px; border-top: 1px solid var(--lpf-seam); padding: 4px 10px; font-size: .92em }\n.lpf-bottom:first-child { border-top: 0 }\n.lpf-record { min-width: 0; flex: 1 }\n.lpf-record summary, .lpf-call .lpf-inspect { cursor: pointer; padding: 3px 4px; border-radius: 5px; min-height: 26px }\n.lpf-record summary { width: fit-content; max-width: 100% }\n.lpf-record[open] summary { margin-bottom: 5px }\n.lpf-inspect { flex: none }\n.lpf-code-label { margin: 4px }\n.lpf-call pre {\n  color: var(--lpf-ink); background: var(--dsw-alias-bg-layer-2); border-radius: 6px;\n  padding: 8px; margin: 0 0 6px; width: 100%; max-height: 32vh; overflow: auto;\n  white-space: pre-wrap; overflow-wrap: anywhere; font: .98em/1.6 ui-monospace, monospace; user-select: text;\n}\n.lpf-gallery { display: flex; flex-wrap: wrap; gap: 8px; padding: 6px 14px 12px }\n.lpf-call .lpf-photo { width: 68px; max-width: 100%; text-align: center; font-size: .9em; cursor: zoom-in }\n.lpf-photo img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: inherit; border: 1px solid var(--lpf-seam) }\n.lpf-call .lpf-photo[aria-pressed=\"true\"] { width: 100%; cursor: zoom-out }\n.lpf-photo[aria-pressed=\"true\"] img { object-fit: contain; aspect-ratio: auto; max-height: 60vh }\n.lpf-unavailable { font-size: .91em }\n@container lpf (max-width: 28em) {\n  .lpf-call .lpf-head {\n    min-height: 32px; display: grid; line-height: 1.45; row-gap: 1px; padding-block: 3px;\n    grid-template-columns: auto minmax(0,1fr) minmax(0,max-content) auto;\n  }\n  .lpf-title, .lpf-status { max-width: 100%; white-space: normal; min-width: 0 }\n  .lpf-topic { grid-row: 2; grid-column: 2 / -1; font-size: .94em }\n  .lpf-topic::before { display: none }\n  .lpf-status { grid-row: 1; grid-column: 3 }\n  .lpf-chevron { grid-row: 1; grid-column: 4 }\n  .lpf-body { margin-inline-start: 0 }\n}\n@container (max-width: 340px) {\n  .lpf-call .lpf-entry, .lpf-passage, .lpf-request, .lpf-problem, .lpf-note, .lpf-gallery { padding-inline: 10px }\n  .lpf-bottom { padding-inline: 6px; flex-wrap: wrap }\n  .lpf-record[open] { flex-basis: 100% }\n}\n@media (pointer: coarse) {\n  .lpf-call .lpf-head, .lpf-record summary, .lpf-call .lpf-inspect { min-height: 44px; padding-block: 8px }\n}\n@media (hover: hover) {\n  .lpf-call button.lpf-head:hover { color: var(--dsw-alias-label-secondary) }\n  .lpf-body :is(button,summary):hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--lpf-ink) }\n}\n@media (prefers-reduced-motion: no-preference) {\n  .lpf-call .lpf-head { transition: color 100ms ease }\n}\n";
    return module.exports;
  }
});
