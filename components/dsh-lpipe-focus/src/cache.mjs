import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFocusJson } from './config.mjs';

const MINUTE = 60_000;
const MAX_MINUTES = 360;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const clamp = (minutes, floor) => Math.max(floor, Math.min(MAX_MINUTES, minutes));

// DSH inputTokens excludes cached reads AND writes; output is not part of the prefix.
function inputSize(usage) {
  if (!usage || ![usage.inputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0].every(nonnegative)) return 0;
  const total = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  return nonnegative(total) ? total : 0;
}

// Inspect only the two adjacent committed requests of this session. Never reach
// through a failed attempt, fork boundary or model switch for a better match.
export function cacheObservation(events) {
  const current = events.at(-1);
  const read = current?.data?.usage?.cacheReadTokens;
  // pi-ai omits cacheReadTokens at zero. Absence cannot distinguish an actual
  // miss from a route that did not report caching: never use it to shorten.
  const currentInput = inputSize(current?.data?.usage);
  if (current?.type !== 'assistant/message' || current.data.interrupted || !nonnegative(read) || !currentInput) return;
  const { provider, model } = current.data.message.source;
  if (!provider || !model) return;
  let start, previous, rewritten = false;
  for (let i = events.length - 2; i >= 0; i--) {
    const ev = events[i];
    if (ev.type === 'assistant/attempt' || (ev.type === 'session/end-seed' && ev.data.inherited)) return;
    if (ev.type === 'step/start') {
      const step = previous ?? current;
      if (ev.data.step !== step.data.step || ev.data.turn !== step.data.turn) return;
      if (previous) {
        const input = inputSize(previous.data.usage);
        const gapMs = start.time - previous.time;
        // A substantially shorter input also rules out a stable prefix even
        // if the Host has no explicit replacement event for the change.
        if (input && nonnegative(gapMs)) return { provider, input, read, gapMs, rewritten: rewritten || currentInput < input * 0.9 };
        return;
      }
      if (start) return;
      start = ev;
    }
    if (ev.type === 'assistant/message') {
      if (previous || !start || ev.data.interrupted || ev.data.message.source.provider !== provider || ev.data.message.source.model !== model) return;
      previous = ev;
    }
    if (previous) continue;
    if (ev.type === 'turn/end' && ['aborted', 'error', 'interrupted', 'forked'].includes(ev.data.reason?.kind)) return;
    if (ev.surfaceOp?.op === 'replace' || ev.type === 'image/offload' || ev.type === 'request/header'
      || ev.type === 'system/message' || ev.type === 'developer/message' || ev.type === 'compaction/start') rewritten = true;
  }
}

export function learnProtection(record, { input, read, gapMs, rewritten }, floor) {
  let minutes = clamp(record?.minutes ?? floor, floor);
  let misses = minutes === record?.minutes && minutes > floor ? record.misses : 0;
  if (read > 0) {
    misses = 0;
    if (gapMs >= minutes * MINUTE) {
      const broad = !rewritten && read >= input * 0.9;
      minutes = clamp(broad ? (Math.floor(gapMs / (60 * MINUTE)) + 1) * 60 : minutes + 60, floor);
    }
  } else if (read === 0 && !rewritten && minutes > floor && gapMs < minutes * MINUTE && gapMs >= (minutes - 60) * MINUTE) {
    if (++misses >= 3) {
      minutes = clamp(minutes - 60, floor);
      misses = 0;
    }
  }
  return { minutes, misses };
}

function loadRecords(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return new Map(); throw error; }
  const rows = JSON.parse(text);
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('Invalid cache protection data.');
  return new Map(Object.entries(rows).filter(([provider, row]) => provider && nonnegative(row?.minutes)
    && nonnegative(row.misses) && row.misses < 3));
}

// A disabled adapter vanishes from listProviders() too. Learn the owning row
// only if its configuration actually declared this route. A catalog entry or
// an environment default is not proof it ever existed in the profile.
function configured(entries, { ns, path }) {
  if (!entries || !ns || !Array.isArray(path) || !path.every(key => typeof key === 'string')) return;
  const row = entries.find(entry => entry.options.id === ns);
  if (!path.length) return Boolean(row); // Standalone rows are addressable even while disabled.
  if (!row) return; // Whole adapter unavailable: not proof of provider deletion.
  let value = row.options.config;
  for (const key of path) {
    if (value == null) return false;
    if (typeof value !== 'object') return;
    if (!Object.hasOwn(value, key)) return false;
    value = value[key];
  }
  return true;
}

function ownerOf(entry, entries) {
  const owner = { ns: entry?.settingsNs, path: entry?.settingsPath };
  if (configured(entries, owner)) return owner;
}

export function createCacheProtection(ctx, { root, allowed, loadConfig, onDiagnostic = () => {} }) {
  const profile = ctx.get?.('profileContext')?.name ?? process.env.DSH_PROFILE ?? 'default';
  const file = join(root, `cache-${encodeURIComponent(profile)}.json`);
  const report = error => onDiagnostic({ event: 'cache-error', message: String(error?.message ?? error) });
  let records, readOnly = false, closed = false;
  try { records = loadRecords(file); }
  catch (error) { records = new Map(); readOnly = true; report(error); }
  const save = () => {
    if (!readOnly) writeFocusJson(root, file, Object.fromEntries(records));
  };
  const minutes = (provider, floor) => clamp(records.get(provider)?.minutes ?? floor, floor);

  function reconcile(ns) {
    try {
      if (!records.size || (ns && ![...records.values()].some(row => row.ns === ns))) return;
      const llm = ctx.get?.('llm');
      const directory = llm?.listConfigurableProviders?.();
      const routes = llm?.listProviders?.();
      const entries = ctx.get?.('configEditor')?.entries?.();
      if (!directory?.length || !routes || !entries?.length) return;
      const active = new Set(routes.map(route => route.id));
      let changed = false;
      for (const [provider, row] of records) {
        if (active.has(provider)) {
          const owner = ownerOf(directory.find(item => item.provider === provider), entries);
          if (owner && (owner.ns !== row.ns || JSON.stringify(owner.path) !== JSON.stringify(row.path))) {
            records.set(provider, { ...row, ...owner });
            changed = true;
          }
        } else if (!directory.some(item => item.provider === provider && item.declared) && configured(entries, row) === false) {
          records.delete(provider);
          changed = true;
        }
      }
      if (changed) save();
    } catch (error) { report(error); }
  }

  ctx.effect?.(() => () => { closed = true; });
  ctx.on?.('app-boot/config-reload', () => reconcile());
  ctx.on?.('settings/document-updated', reconcile);
  const observe = async (session, event) => {
    try {
      const agent = ctx.get?.('agents')?.get?.(session.id);
      if (!agent || agent.session !== session || !allowed(agent) || !session.readEvents) return;
      // A very long or incomplete pair is simply not a trustworthy sample.
      const from = Math.max(session.inheritedEventCount ?? 0, event.seq - 255);
      const sample = cacheObservation(await session.readEvents(from, event.seq + 1));
      if (!sample || closed) return;
      const floor = loadConfig().idleMinutes;
      const { provider } = sample;
      const previous = records.get(provider);
      const next = learnProtection(previous, sample, floor);
      if (next.minutes === minutes(provider, floor) && next.misses === (previous?.misses ?? 0)) return;
      const llm = ctx.get?.('llm');
      if (llm?.listProviders && !llm.listProviders().some(route => route.id === provider)) return;
      const owner = ownerOf(llm?.listConfigurableProviders?.().find(item => item.provider === provider),
        ctx.get?.('configEditor')?.entries?.());
      records.set(provider, { ...previous, ...next, ...owner });
      save();
      onDiagnostic({ event: 'cache-protection', provider, ...next });
    } catch (error) { report(error); }
  };
  ctx.on?.('session/event', (session, event) => {
    if (event.type === 'assistant/message' && nonnegative(event.data.usage?.cacheReadTokens)) return observe(session, event);
  });
  reconcile();
  return {
    minutes,
    list(floor) {
      let routes;
      try { routes = ctx.get?.('llm')?.listProviders?.(); } catch (error) { report(error); }
      const providers = routes ? routes.map(route => route.id) : [...records.keys()];
      return providers.sort().map(provider => ({ provider, minutes: minutes(provider, floor) }));
    },
  };
}
