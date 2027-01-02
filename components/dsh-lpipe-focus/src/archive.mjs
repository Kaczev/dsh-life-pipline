import { collectFocusHistory } from './tools.mjs';
import { activeGroups, buildTodoMessage, createFocusUserMessage, FOCUS_SOURCE_KIND, memoryText } from './render.mjs';

export function historyIndex(ids) {
  const names = [...new Set(ids)];
  if (!names.length) return '';
  return `Earlier memories (focus_read lists names): ${names.length > 16 ? '… ' : ''}${names.slice(-16).join(', ')}`;
}

// A checkpoint may leave a raw tail. Recovery is a reminder, never a new
// boundary. Re-emit only missing accounts and a small directory, not quotes.
export function recoveryNotice(events, evs, incoming, session, { tokenMeter, budget, history } = {}) {
  const checkpoint = evs.findLast(ev => ev?.type === 'user/message' && ev.data.source?.kind === 'compact-checkpoint');
  if (!checkpoint) return;
  const seen = msg => msg?.source?.kind === FOCUS_SOURCE_KIND && msg.source.recovered === checkpoint.seq;
  if (incoming.some(seen) || events.some(e => e.seq > checkpoint.seq && e.type === 'user/message' && seen(e.data))) return;
  const h = history ?? collectFocusHistory(events, Infinity, session);
  const visible = new Set(), messages = [];
  for (const ev of evs) {
    const item = h.visibleLayers.get(ev.seq);
    for (const entry of item?.entries ?? []) visible.add(entry.key);
    if (item?.layer) for (const row of item.layer.threads ?? [item.layer]) visible.add(h.current.get(row.key)?.key);
  }
  const available = [...h.current.values()].filter(e => !visible.has(e.key));
  if (!available.length) return;
  const legacyOnly = !h.memories.some(entry => !entry.legacy);
  if (legacyOnly) {
    const ids = [...h.layersByKey.values()].filter(l => !h.retired.has(l.key) || activeGroups(l, h.retired).length).map(l => l.id);
    const index = historyIndex(ids);
    if (index) messages.push(createFocusUserMessage({ text: index,
      source: { kind: FOCUS_SOURCE_KIND, layer: 'recovery', recovered: checkpoint.seq } }));
    const pending = buildTodoMessage(h.currentTodos);
    if (pending) messages.push(createFocusUserMessage({ text: pending.content[0].text, source: { ...pending.source, recovered: checkpoint.seq } }));
    return messages.length ? messages : undefined;
  }
  const accounts = [], directory = [];
  let room = Math.min(16_000, Number.isFinite(budget) ? Math.floor(budget / 5) : 16_000);
  for (const entry of available.reverse().sort((a, b) => Number(!!b.pending) - Number(!!a.pending))) {
    if (entry.mode === 'keep' && entry.text && (!entry.legacy || entry.pending)) {
      const cost = entry.text.length + entry.name.length + 8;
      if (cost <= room) { accounts.unshift(entry); room -= cost; continue; }
    }
    if (directory.length < 16 && entry.name.length <= 256) directory.unshift(entry);
  }
  const estimate = msg => tokenMeter?.estimateMessage?.(msg) ?? msg.content[0].text.length;
  const spare = Number.isFinite(budget) && tokenMeter?.measure ? budget - tokenMeter.measure(session).totalTokens
    - incoming.reduce((sum, msg) => sum + estimate(msg), 0) : Infinity;
  for (;;) {
    const entries = [...directory, ...accounts];
    const view = { keys: entries.map(e => e.key), short: directory.map(e => e.key) };
    const text = memoryText(entries, events, view.short, entries.length < available.length) + '\nUse focus_read to list all memories.';
    const msg = createFocusUserMessage({ text, source: { kind: FOCUS_SOURCE_KIND, layer: 'recovery', recovered: checkpoint.seq, view } });
    if (estimate(msg) < spare) return [msg];
    if (directory.length) directory.shift();
    else if (accounts.length) accounts.shift();
    else return;
  }
}
