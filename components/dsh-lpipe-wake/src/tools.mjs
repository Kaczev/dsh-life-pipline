import { MAX_PLANNED, normalizeState } from './engine.mjs';
import { plannedWakeSummary } from './feedback.mjs';
import { parseDuration, parseWakeTime } from './time.mjs';
export { parseDuration } from './time.mjs';

const asIso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** Local wall-clock text for the summaries I read back. */
function clockText(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function readSchedule(runner, now) {
  const state = normalizeState(runner.snapshot(), now());
  const next = state.plannedWakes[0] ?? null;
  return {
    now: asIso(now()),
    natural: {
      enabled: state.naturalEnabled !== false,
      nextWakeAt: asIso(state.nextWakeAt),
      lockUntil: asIso(state.naturalLockUntil),
      intervalMs: state.defaultIntervalMs,
      lastActivityEndedAt: asIso(state.lastActivityEndedAt),
    },
    manual: {
      enabled: state.manualEnabled !== false,
      next: next ? { at: asIso(next.at), reason: next.reason } : null,
      count: state.plannedWakes.length,
      plannedWakes: state.plannedWakes.map((plan) => ({ id: plan.id, at: asIso(plan.at), reason: plan.reason })),
    },
    lastWokeAt: asIso(state.lastWokeAt),
    lastWokeKind: state.lastWokeKind,
    lastWokeReason: state.lastWokeReason,
    lastCancelled: state.lastCancelled
      ? {
        at: asIso(state.lastCancelled.at),
        cancelledAt: asIso(state.lastCancelled.cancelledAt),
        reason: state.lastCancelled.reason,
        source: state.lastCancelled.source,
      }
      : null,
  };
}

function lockedUntil(natural, now) {
  if (!natural.lockUntil) return null;
  const at = Date.parse(natural.lockUntil);
  if (!Number.isFinite(at) || at <= now) return null;
  return at;
}

function naturalLine(natural, now = Date.now()) {
  const status = natural.nextWakeAt
    ? `${clockText(Date.parse(natural.nextWakeAt))}，即上次结束行动 + ${Math.round(natural.intervalMs / 60000)} 分钟。`
    : '还没有起算（主会话里还没有事件）。';
  const at = lockedUntil(natural, now);
  const marks = [];
  if (natural.enabled === false) marks.push('开关关着，这个点不会叫');
  if (at !== null) marks.push(`${clockText(at)} 之前锁着，到点自动恢复`);
  const tail = marks.length > 0 ? `（${marks.join('；')}。）` : '';
  return `自然唤醒：${status}${tail}`;
}

/** `30 分钟后`, `2 小时后` — how far a planned moment is from now. */
function gapText(at, now) {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return '就在此刻';
  if (minutes < 60) return `${minutes} 分钟后`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时后` : `${hours} 小时 ${rest} 分钟后`;
}

/** Reasons I type often end in a full stop; never stack two. */
function trimStop(text) {
  return String(text ?? '').trim().replace(/[。．.！!？?，,；;、\s]+$/u, '');
}

/** A missing plan explains itself when somebody cancelled one recently. */
function cancelledNote(lastCancelled, lastWokeAt) {
  if (!lastCancelled) return '';
  const cancelledAt = Date.parse(lastCancelled.cancelledAt);
  const wokeAt = lastWokeAt ? Date.parse(lastWokeAt) : NaN;
  if (!Number.isFinite(cancelledAt)) return '';
  if (Number.isFinite(wokeAt) && wokeAt >= cancelledAt) return '';
  const who = lastCancelled.source === 'tool' ? '我' : '你';
  return `原定 ${clockText(Date.parse(lastCancelled.at))} 的那个在 ${clockText(cancelledAt)} 被${who}取消了。`;
}

function manualLine(manual, lastCancelled, lastWokeAt) {
  if (!manual.next) {
    const note = cancelledNote(lastCancelled, lastWokeAt);
    return note ? `主动唤醒：没有安排（${note}）` : '主动唤醒：没有安排。';
  }
  const when = clockText(Date.parse(manual.next.at));
  const reason = trimStop(manual.next.reason);
  const why = reason ? `缘由：${reason}。` : '没有写缘由。';
  const more = manual.count > 1 ? `另有 ${manual.count - 1} 个，` : '';
  const tail = manual.enabled ? '' : '（开关关着，这个点不会叫。）';
  return `主动唤醒：${when}，${more}${why}${tail}`;
}

const fields = {
  time: { type: 'string', minLength: 1, description: 'A positive delay, a local clock time, a local date and time, or an ISO 8601 timestamp with an offset. A delay without a unit is in minutes. A clock time means its next occurrence.' },
  id: { type: 'string', minLength: 1, description: 'The ID of the planned wake to cancel.' },
  reason: { type: 'string', description: 'Why the wake is scheduled.' },
};

const actions = {
  check: { required: [], optional: [] },
  schedule: { required: ['time'], optional: ['reason'] },
  cancel: { required: ['id'], optional: [] },
  lock: { required: ['time'], optional: [] },
  unlock: { required: [], optional: [] },
};

function parseFutureTime(value, now) {
  const delay = parseDuration(value);
  const at = delay === null ? parseWakeTime(value, now) : now + delay;
  return at !== null && at > now && Number.isFinite(new Date(at).getTime()) ? at : null;
}

function withPlans(schedule, summary) {
  const plans = plannedWakeSummary({
    plannedWakes: schedule.manual.plannedWakes.map(item => ({ ...item, at: Date.parse(item.at) })),
    manualEnabled: schedule.manual.enabled,
  });
  return { ...schedule, summary: `${summary}\n${plans}` };
}

export function createWakeTools({ runner, now = () => Date.now() }) {
  return [{
    name: 'wake',
    description: 'Use `check` to list planned wakes and see whether natural wakes are locked. Use `schedule` with `time` and an optional `reason` to add a planned wake and get its ID. Use `cancel` with `id` to cancel one planned wake. Use `lock` with `time` to pause natural wakes until then without affecting planned wakes. Use `unlock` to remove the lock.',
    parameters: {
      type: 'object',
      oneOf: Object.entries(actions).map(([action, { required, optional }]) => ({
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', const: action, description: 'The operation to perform.' },
          ...Object.fromEntries([...required, ...optional].map(field => [field, fields[field]])),
        },
        required: ['action', ...required],
      })),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: { id: { type: 'string' }, summary: { type: 'string' } },
        required: ['summary'],
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(input) {
      const { action } = input ?? {};
      const schedule = readSchedule(runner, now);
      if (typeof action !== 'string' || !Object.hasOwn(actions, action)) {
        return withPlans(schedule, '请选择 `action`：`check`、`schedule`、`cancel`、`lock` 或 `unlock`。');
      }
      const { required, optional } = actions[action];
      const allowed = ['action', ...required, ...optional];
      const extra = Object.keys(input).find(field => !allowed.includes(field));
      if (extra !== undefined) return withPlans(schedule, `\`${action}\` 不接受字段 \`${extra}\`。`);
      for (const field of required) {
        if (typeof input[field] !== 'string' || !input[field].trim()) {
          return withPlans(schedule, `\`${action}\` 需要非空的 \`${field}\`。`);
        }
      }
      if (Object.hasOwn(input, 'reason') && typeof input.reason !== 'string') {
        return withPlans(schedule, '`reason` 必须是字符串。');
      }

      if (action === 'check') {
        const result = withPlans(schedule, manualLine(schedule.manual, schedule.lastCancelled, schedule.lastWokeAt));
        return { ...result, summary: `${result.summary}\n${naturalLine(schedule.natural, now())}` };
      }
      if (action === 'cancel') {
        if (!schedule.manual.plannedWakes.some(plan => plan.id === input.id)) {
          return withPlans(schedule, '没有找到这个 ID 对应的主动唤醒，未取消任何安排。');
        }
        runner.cancelWake(input.id, 'tool');
        return withPlans(readSchedule(runner, now), '那个主动唤醒已经取消。');
      }
      if (action === 'unlock') {
        runner.setNaturalLock(null);
        return withPlans(readSchedule(runner, now), '自然唤醒的锁解开了。');
      }

      const current = now();
      const at = parseFutureTime(input.time, current);
      if (at === null) {
        return withPlans(schedule, '时间无效或已过去。请用正时长、本机时钟、本机日期和时间，或带时区的 ISO 时间。');
      }
      if (action === 'lock') {
        runner.setNaturalLock(at);
        const tail = schedule.natural.enabled === false ? '自然唤醒开关本来就关着，锁是多余的。' : '';
        return withPlans(readSchedule(runner, now), `自然唤醒锁到 ${clockText(at)}（${gapText(at, current)}），这段时间不会自己醒来。${tail}`);
      }
      if (schedule.manual.count >= MAX_PLANNED) {
        return withPlans(schedule, `主动唤醒安排已达上限（${MAX_PLANNED} 个），本次没有新增。请先取消不再需要的安排。`);
      }
      const existingIds = new Set(schedule.manual.plannedWakes.map(plan => plan.id));
      runner.planWake({ at, reason: input.reason?.trim().slice(0, 200) ?? '' });
      const after = readSchedule(runner, now);
      const added = after.manual.plannedWakes.find(plan => !existingIds.has(plan.id));
      if (!added) return withPlans(after, '没有新增主动唤醒安排。');
      const tail = after.manual.enabled ? '' : '主动唤醒开关关着：这条排进去也不会触发。';
      return { ...withPlans(after, `主动唤醒定在 ${clockText(at)}（${gapText(at, current)}）[id: ${added.id}]。${tail}`), id: added.id };
    },
  }];
}
