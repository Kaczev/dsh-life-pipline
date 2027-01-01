import { randomUUID } from 'node:crypto';
import { activeGroups, buildAnchorMessage, createFocusUserMessage, FOCUS_SOURCE_KIND, memoryText, projectedText } from './render.mjs';
import { historyIndex } from './archive.mjs';

const threadOf = layer => layer.id ?? 'legacy';
const parts = row => row.item.layer?.threads ?? (row.item.layer ? [row.item.layer] : []);
const marker = (text, ids = []) => createFocusUserMessage({ text, source: { kind: FOCUS_SOURCE_KIND, layer: 'archive', ids } });

// Measure the actual replacement text (including notes and IDs), never the size of the durable source.
function render(row, events, retired) {
  const { item, projection, original } = row;
  if (item.kind === 'anchors') {
    const groups = item.groups.filter(g => !retired.has(g.key) && !projection.omit.includes(g.key));
    return groups.length ? buildAnchorMessage(groups) : null;
  }
  const text = projectedText(item.layer, events, retired, projection, original);
  if (!text) return null;
  if (!item.layer.threads && retired.has(item.layer.key) && !projection.index) {
    return buildAnchorMessage(activeGroups(item.layer, retired).filter(g => !projection.omit.includes(g.key)));
  }
  return createFocusUserMessage({ text, source: { ...original.source, projection } });
}

// Keep the v4–6 collector for sessions that have never written a named memory.
// Once migrated, a free-text account is never a candidate for age-based eviction.
export function planCollection(options) {
  if (options.history.memories?.some(e => !e.legacy)) return collectMemories(options);
  return collectLegacy(options);
}

function collectMemories({ evs, events, history, idle, tokens, budget, config, meter, measurement }) {
  const pressure = Number.isFinite(budget) && tokens >= budget;
  if (!pressure && !idle) return;
  const target = Math.floor(budget * (config.targetPercent ?? 40) / 100);
  const cost = msg => meter?.estimateMessage?.(msg) ?? Math.ceil(msg.content.reduce((n, b) => n + (b.text?.length ?? 0), 0) / 4);
  const removedKeys = [], shortened = [], archived = [], spans = [], runs = [];
  const actions = [], seen = new Set();
  const legacy = new Map(history.memories.filter(e => e.legacy && e.mode !== 'retired').map(e => [e.name, e]));
  function asView(ev, item) {
    if (item?.kind === 'memory' || item?.kind === 'memory-view') return item;
    if (!['equivalence', 'anchors'].includes(item?.kind)) return;
    const p = ev.data.source.projection ?? {}, entries = [], short = [];
    function include(name, brief) {
      const entry = legacy.get(name);
      if (!entry) return;
      entries.push(entry);
      if (brief) short.push(entry.key);
    }
    if (item.groups) for (const g of item.groups) include(g.key, true);
    for (const row of item.layer?.threads ?? (item.layer ? [item.layer] : [])) {
      const archived = p.archived?.includes(row.key);
      if (!archived) include(row.key, false);
      for (const g of activeGroups(row)) if (!p.omit?.includes(g.key)) {
        include(g.key, archived || history.retired.has(row.key) || p.short?.includes(g.key));
      }
    }
    return { entries, short, hidden: Boolean(p.index || p.archived?.length || p.omit?.length) };
  }
  let after = tokens;
  // Do not coalesce across an instruction, raw turn, checkpoint, reference
  // image or another plugin. Each surviving entry stays in its original run.
  for (const [i, ev] of evs.entries()) {
    const item = asView(ev, history.visibleLayers.get(ev.seq));
    if (!item) continue;
    let run = runs.at(-1);
    if (!run || run.end !== i - 1) {
      run = { start: i, end: i, original: 0, entries: [], short: new Set(), hidden: false };
      runs.push(run);
    }
    run.end = i;
    const node = measurement?.nodes?.[i];
    run.original += node?.seq === ev.seq ? node.tokens : cost(ev.data);
    run.hidden ||= item.hidden || ev.data.source.view?.hidden === true;
    for (const entry of item.entries) {
      if (history.current.get(entry.name) !== entry || seen.has(entry.key)) {
        removedKeys.push(entry.key);
        continue;
      }
      seen.add(entry.key);
      run.entries.push(entry);
      if (item.short.includes(entry.key)) run.short.add(entry.key);
      if (entry.seq && entry.mode === 'keep' && !run.short.has(entry.key)) actions.push({ run, entry, tier: 1 });
      if (entry.seq || entry.mode === 'remember' || item.short.includes(entry.key)) actions.push({ run, entry, tier: 2 });
    }
  }
  function renderRun(run) {
    const keys = run.entries.map(e => e.key), short = [...run.short];
    const view = { keys, short, ...(run.hidden && { hidden: true }) };
    const text = memoryText(run.entries, events, short, run.hidden) || '<folded/>';
    return createFocusUserMessage({ text, source: { kind: FOCUS_SOURCE_KIND, layer: 'memory-view', view } });
  }
  for (const run of runs) {
    run.msg = renderRun(run);
    run.size = cost(run.msg);
    after += run.size - run.original;
  }
  if (pressure && after > target) {
    // Only the replaceable last, automatic block can be released. In
    // particular never reattach a projected image while removing that block.
    for (const [i, ev] of evs.entries()) {
      if (after <= target || ev.type !== 'user/message') continue;
      const { source, content } = ev.data;
      if (source?.kind !== FOCUS_SOURCE_KIND || !['references', 'continuity'].includes(source.layer)
        || !source.recentSeqs?.length || content.at(-1)?.type !== 'text') continue;
      if (source.layer === 'references' && events.some(e => e.type === 'image/offload' && e.data.targets.some(t => t.seq === ev.seq))) continue;
      const { recentSeqs, ...rest } = source;
      const msg = content.length > 1 ? { id: randomUUID(), role: 'user', content: content.slice(0, -1), source: rest }
        : createFocusUserMessage({ text: '<folded/>', source: rest });
      const saved = cost(ev.data) - cost(msg);
      if (saved > 0) { after -= saved; spans.push({ start: i, end: i, msg }); }
    }
    for (const { run, entry, tier } of actions.sort((a, b) => a.tier - b.tier)) {
      if (after <= target) break;
      const candidate = { ...run, short: new Set(run.short) };
      if (tier === 1) candidate.short.add(entry.key);
      else {
        candidate.entries = run.entries.filter(e => e !== entry);
        candidate.short.delete(entry.key);
        candidate.hidden = true;
      }
      candidate.msg = renderRun(candidate);
      candidate.size = cost(candidate.msg);
      if (candidate.size >= run.size) continue;
      after += candidate.size - run.size;
      (tier === 1 ? shortened : archived).push(entry.key);
      Object.assign(run, candidate);
    }
  }
  for (const { start, end, msg, original, size } of runs) {
    if (start === end && msg.content[0].text === evs[start].data.content[0].text) { after += original - size; continue; }
    spans.push({ start, end, msg });
  }
  const net = tokens - after;
  if (!spans.length || (pressure ? net <= 0 || after >= budget : net < 128)) return;
  return { spans: spans.sort((a, b) => a.start - b.start), stats: { reason: pressure ? 'threshold' : 'idle', removedKeys, shortened, archived, net } };
}

function collectLegacy({ evs, events, history, idle, tokens, budget, config, meter, measurement }) {
  const pressure = Number.isFinite(budget) && tokens >= budget;
  if (!pressure && !idle) return;
  const { visibleLayers, retired, currentPending } = history;
  const cost = msg => msg ? meter?.estimateMessage?.(msg) ?? Math.ceil(msg.content[0].text.length / 4) : 0;
  const rows = [], latest = new Map(), previous = new Set();
  function remember(id) {
    // historyIndex displays the last 16 names and needs one more to signal truncation.
    previous.add(id);
    if (previous.size > 17) previous.delete(previous.values().next().value);
  }
  let rebuiltLegacy = false;
  let floor = tokens;
  for (const [i, ev] of evs.entries()) {
    const source = ev?.type === 'user/message' && ev.data.source;
    const directory = pressure && source?.kind === FOCUS_SOURCE_KIND && source.layer === 'archive';
    const item = directory ? { kind: 'archive' } : visibleLayers.get(ev?.seq);
    if (!item) continue;
    const original = ev.data, p = original.source.projection;
    const node = measurement?.nodes?.[i];
    const size = node?.seq === ev.seq ? node.tokens : cost(original);
    const row = { i, original, item, size, next: original,
      projection: { archived: [...(p?.archived ?? [])], short: [...(p?.short ?? [])], omit: [...(p?.omit ?? [])], index: p?.index, ids: p?.ids } };
    rows.push(row);
    floor -= size;
    if (pressure && (directory || p?.index)) {
      // Old directories had no structured IDs. Rebuild from the durable history, never the display text.
      const ids = directory ? source.ids : p.ids;
      if (Array.isArray(ids)) {
        for (const id of ids) remember(id);
      } else if (!rebuiltLegacy) {
        for (const layer of history.layersByKey.values()) {
          if (!retired.has(layer.key) || activeGroups(layer, retired).length) remember(threadOf(layer));
        }
        rebuiltLegacy = true;
      }
      delete row.projection.index;
      delete row.projection.ids;
    }
    for (const l of parts(row)) {
      if (retired.has(l.key)) continue;
      if (row.projection.archived.includes(l.key)) {
        if (pressure) remember(threadOf(l));
      } else if (l.context || !item.layer.threads) latest.set(threadOf(l), l.key);
    }
  }
  // Scenario C: even removing all Focus bodies would leave the host over budget.
  if (!rows.length || (pressure && floor >= budget)) return;
  const target = Math.floor(budget * (config.targetPercent ?? 40) / 100);
  const safe = Math.floor(budget * config.nudgePercent / 100);
  const removedKeys = [], archived = [], shortened = [], actions = [];
  let after = tokens;
  function change(row, field, key) {
    if (field) row.projection[field].push(key);
    const next = render(row, events, retired);
    const size = cost(next);
    if (field && size >= row.size) { row.projection[field].pop(); return false; }
    after += size - row.size;
    row.size = size;
    row.next = next;
    return true;
  }
  for (const row of rows) {
    if (row.item.kind === 'archive') {
      after -= row.size;
      row.next = null;
      continue;
    }
    const layers = parts(row);
    const groups = row.item.groups ?? layers.flatMap(l => activeGroups(l));
    const dead = [...layers, ...groups].filter(l => retired.has(l.key));
    if (dead.length || (pressure && row.original.source.projection?.index)) {
      change(row);
      removedKeys.push(...dead.map(l => l.key));
    }
    if (!pressure) continue;
    const { short, omit, archived: hidden } = row.projection;
    for (const g of groups) {
      if (retired.has(g.key) || omit.includes(g.key)) continue;
      if (layers.length && !short.includes(g.key)) actions.push({ row, field: 'short', key: g.key, rank: 0 });
      actions.push({ row, field: 'omit', key: g.key, rank: 5 });
    }
    for (const l of layers) {
      if (retired.has(l.key) || hidden.includes(l.key) || (row.item.layer.threads && !l.context)) continue;
      const id = threadOf(l);
      const rank = 1 + Number(currentPending.has(id)) + 2 * Number(latest.get(id) === l.key);
      actions.push({ row, field: 'archived', key: l.key, id, rank });
    }
  }
  // Older entries first within each tier. Protect the newest pending context if the
  // host is already safe and the requested low-water mark cannot be reached.
  // At most one directory is emitted, and only after a body or anchor actually left the view.
  const directoryCost = () => previous.size ? cost(marker(historyIndex([...previous]))) : 0;
  let reserve = directoryCost();
  for (const { row, field, key, rank, id } of actions.sort((a, b) => a.rank - b.rank)) {
    if (after + reserve <= target || (rank >= 4 && floor > target && after + reserve < safe)) break;
    if (!change(row, field, key)) continue;
    if (field === 'short') { shortened.push(key); continue; }
    if (id) archived.push(key);
    const owner = id ?? (key.includes(':') ? key.split(':')[0] : 'legacy');
    if (!previous.has(owner)) { remember(owner); reserve = directoryCost(); }
  }
  const changes = new Map();
  for (const row of rows) {
    if (row.next?.content[0].text !== row.original.content[0].text) changes.set(row.i, row.next);
  }
  if (!changes.size) return;
  // A replace-only surface can absorb a retired run into its next verified Focus node.
  // Never copy a raw user message, tool result or another plugin's injection.
  const spans = [];
  let index = historyIndex([...previous]);
  for (const [i, next] of changes) {
    if (i <= (spans.at(-1)?.end ?? -1)) continue;
    if (next) { spans.push({ start: i, end: i, msg: next }); continue; }
    let end = i;
    while (changes.get(end + 1) === null) end++;
    if (index) { spans.push({ start: i, end, msg: marker(index, [...previous]) }); index = ''; }
    else if (visibleLayers.has(evs[end + 1]?.seq)) {
      end++;
      const msg = changes.get(end) ?? { ...evs[end].data, id: randomUUID() };
      spans.push({ start: i, end, msg });
    }
    else spans.push({ start: i, end, msg: marker('<folded/>') });
  }
  if (index) {
    const span = spans.find(s => s.msg.source.layer === 'equivalence');
    if (span) {
      const row = rows.find(r => r.i === span.start);
      row.projection.index = index;
      row.projection.ids = [...previous];
      span.msg = render(row, events, retired);
    }
  }
  const net = spans.reduce((n, s) => {
    for (let i = s.start; i <= s.end; i++) n += cost(evs[i].data);
    return n - cost(s.msg);
  }, 0);
  if (pressure && (net <= 0 || tokens - net >= budget)) return;
  return { spans, stats: { reason: pressure ? 'threshold' : 'idle', removedKeys, shortened, archived, net } };
}
