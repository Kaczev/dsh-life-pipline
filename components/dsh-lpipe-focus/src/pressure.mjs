import { FOCUS_SOURCE_KIND } from './render.mjs';

// DSH prices the threshold against the full window, not window - maxTokens.
// The output cap only affects retained-tail validation and the small-route fallback.
function pressureBudget(capacity, maxTokens, route, policy) {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) return Infinity;
  const override = route && Array.isArray(policy?.modelPolicies)
    ? policy.modelPolicies.find(p => p?.provider === route.provider && p?.model === route.model) : undefined;
  const ratio = override?.thresholdRatio ?? policy?.thresholdRatio;
  const headroom = override?.headroomTokens ?? policy?.headroomTokens;
  const trigger = Math.floor(Math.min(
    capacity * (Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : 0.9),
    capacity - (Number.isSafeInteger(headroom) && headroom >= 0 ? headroom : 32_768),
  ));
  const available = capacity - (maxTokens ?? 0);
  const retention = override?.retainTokens != null || override?.retainRatio != null ? override : policy;
  const tail = (override?.retainTail ?? policy?.retainTail)
    ? retention.retainTokens ?? Math.floor(available * (retention.retainRatio ?? 0.16)) : 0;
  if (trigger > 0 && tail >= 0 && trigger > tail) return trigger;
  // Smaller routes need custom headroom. When the default policy cannot run,
  // use a conservative fraction of the remaining message budget instead.
  return available > 0 ? Math.max(1, Math.floor(available * 0.7)) : Infinity;
}

export function estimateBudget(session, _llm, policy) {
  const route = session.requestHeader?.()?.config;
  return pressureBudget(session.requestContext?.()?.contextWindow, route?.maxTokens, route, policy);
}

// Mirror compaction-basic's switchedHeader. Keep user-chosen limits, never
// carry an adapter default (or stale reasoning effort) into a different route.
function stepHeader(previous, selection) {
  if (!selection?.provider || !selection.model ||
      (previous?.config.provider === selection.provider && previous.config.model === selection.model)) return previous;
  const config = { ...previous?.config, ...selection };
  if (selection.reasoningEffort === undefined) delete config.reasoningEffort;
  if (previous?.adapterDefaults?.maxTokens) delete config.maxTokens;
  const header = { ...previous, config };
  delete header.adapterDefaults;
  return header;
}

export async function resolveStepBudget({ agent, modelSelection, signal, llm, compaction, onDiagnostic }) {
  signal?.throwIfAborted();
  const { session } = agent;
  const previous = session.requestHeader?.();
  const header = stepHeader(previous, modelSelection);
  const route = header?.config;
  const context = session.requestContext?.();
  // Never fall back to a previous route's capacity on an unresolved switch.
  const current = context?.provider && context.model
    ? context.provider === route?.provider && context.model === route?.model : header === previous;
  let capacity = current ? context?.contextWindow : undefined;
  let maxTokens = route?.maxTokens;
  if (route?.provider && route.model && llm?.resolveModelInfo) {
    try {
      const info = await llm.resolveModelInfo(route.provider, route.model, signal);
      capacity = info?.context?.contextWindow ?? capacity;
      maxTokens ??= info?.defaultMaxTokens;
    } catch (error) {
      signal?.throwIfAborted();
      onDiagnostic?.({ event: 'model-budget-error', sessionId: session.id, message: String(error?.message ?? error) });
    }
  }
  signal?.throwIfAborted();
  return { budget: pressureBudget(capacity, maxTokens, route, compaction?.config), header };
}

const own = source => source?.kind === FOCUS_SOURCE_KIND;
const notice = source => own(source) && (source.layer === 'pressure' || source.layer === 'nudge');
const levelOf = (value, warn, critical) => value >= critical ? 2 : value >= warn ? 1 : 0;

function classify({ tokens, budget, imageCount }, config, contextWork = true, imageWork = true) {
  const text = contextWork ? levelOf(tokens * 100, budget * config.nudgePercent, budget * config.pressurePercent) : 0;
  const images = imageWork ? levelOf(imageCount, config.nudgeImages, config.pressureImages) : 0;
  const highest = Math.max(text, images);
  return {
    level: highest === 2 ? 'critical' : highest === 1 ? 'elevated' : null,
    reason: !highest ? null : text === images ? 'both' : text > images ? 'context' : 'image',
  };
}

function visibleImages(message) {
  if (!Array.isArray(message?.content)) return 0;
  return message.content.reduce((n, b) => n + Number(b?.type === 'image' && !b.offloaded), 0);
}

function inspectPressure({ session, incoming = [], evs, lastLayerIdx = -1, tokenMeter, llm, onDiagnostic,
  budget = estimateBudget(session, llm), header }) {
  let measured;
  try { measured = tokenMeter?.measure?.(session, header); }
  catch (error) {
    // A broken or missing meter must not disable the independent image warning.
    onDiagnostic?.({ event: 'meter-error', sessionId: session.id, message: String(error?.message ?? error) });
  }
  let tokens = measured?.totalTokens ?? 0;
  let imageCount = 0, newImages = 0, work = 0;
  let nudged = false, criticalCount = 0, lastCritical;
  const estimate = msg => measured ? tokenMeter.estimateMessage?.(msg) ?? 0 : 0;
  function account(msg, images, cost) {
    const source = msg.source;
    if (own(source)) {
      if (source.layer === 'nudge') nudged = true;
      if (source.layer === 'pressure') {
        // The old character notice has no growth baseline. Treat it as a
        // warning, so a real critical crossing can still upgrade it once.
        if (Number.isFinite(source.tokens) && Number.isFinite(source.imageCount)) {
          criticalCount++;
          lastCritical = source;
        } else nudged = true;
      }
      return;
    }
    newImages += images;
    if (msg.role === 'assistant' || msg.role === 'tool' || source?.kind === 'user' || source?.kind === 'dsh-lpipe-chat') {
      work += cost ?? estimate(msg);
    }
  }
  for (const [i, ev] of evs.entries()) {
    const msg = ev?.type === 'user/message' ? ev.data : ev?.data?.message;
    if (!msg) continue;
    // An image/offload event changes the projection, not the original block.
    // Avoid deriving hundreds of unaffected text-only messages on every step.
    let images = visibleImages(msg);
    if (images && session.deriveEventMessage) images = visibleImages(session.deriveEventMessage(ev));
    imageCount += images;
    if (i <= lastLayerIdx) continue;
    const node = measured?.nodes?.[i];
    account(msg, images, node?.seq === ev.seq ? node?.tokens : undefined);
  }
  for (const msg of incoming) {
    const images = visibleImages(msg), cost = estimate(msg);
    imageCount += images;
    tokens += cost;
    account(msg, images, cost);
  }
  return { stats: { tokens, budget, imageCount }, newImages, work, nudged, criticalCount, lastCritical };
}

// Cleanup is independent of reminder pacing and may reclaim superseded layers
// even if there is no new work to fold.
export function measurePressure(options) {
  const { stats } = inspectPressure(options);
  return { ...stats, ...classify(stats, options.config) };
}

export function evaluatePressure(options) {
  const { session, incoming = [], config, lastLayerIdx = -1, onDiagnostic } = options;
  if (incoming.some(msg => notice(msg.source))) return null;
  const { stats, work, newImages, nudged, criticalCount, lastCritical } = inspectPressure(options);
  const { tokens, budget, imageCount } = stats;
  // Do not repeatedly fold a large fixed prefix or the references just selected.
  const minimum = lastLayerIdx < 0 ? 1 : Math.min(2048, Math.ceil(budget / 100));
  const { level, reason } = classify(stats, config, work >= minimum || newImages > 0, newImages > 0);
  if (!level || (level === 'elevated' && (nudged || lastCritical))) return null;
  if (lastCritical) {
    // At most one retry per unconverted span. Compare only a currently critical
    // dimension to avoid triggering on unrelated small requests or stale usage.
    const grew = reason !== 'image' && tokens - lastCritical.tokens >= Math.ceil(budget / 20);
    const added = reason !== 'context' && imageCount - lastCritical.imageCount >= Math.ceil(config.pressureImages / 10);
    if (criticalCount >= 2 || !(grew || added)) return null;
  }
  const result = { level, reason, tokens, imageCount, ...(Number.isFinite(budget) ? { budget } : {}) };
  onDiagnostic?.({ event: level === 'critical' ? 'pressure' : 'nudged', sessionId: session.id, ...result });
  return result;
}
