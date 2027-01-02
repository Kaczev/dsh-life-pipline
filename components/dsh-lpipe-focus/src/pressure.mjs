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

function contextLevel({ tokens, budget }, config) {
  // A large input can cross several lines at once. Never issue a weaker
  // notice ahead of, or in addition to, the one the current budget needs.
  if (tokens * 100 >= budget * config.pressurePercent) return 'critical';
  if (tokens * 100 >= budget * config.nudgePercent) return 'elevated';
  if (config.comfortTokens > 0 && tokens >= config.comfortTokens) return 'comfort';
  return null;
}

function classify(context, images) {
  return {
    level: context ?? (images ? 'elevated' : null),
    reason: context ? images ? 'both' : 'context' : images ? 'image' : null,
  };
}

function visibleImages(message) {
  if (!Array.isArray(message?.content)) return 0;
  return message.content.reduce((n, b) => n + Number(b?.type === 'image' && !b.offloaded), 0);
}

// measure() has already priced committed nodes. For inputs and hypothetical
// replacements, substitute the routed image price for the structural estimate.
export function estimateUncommitted(msg, estimate, llm, route) {
  const images = Array.isArray(msg.content) && msg.content.filter(b => b.type === 'image');
  if (!images?.length || !route?.provider || !route.model || !llm?.imageRequestPricing) return estimate(msg);
  let prices;
  try {
    prices = llm.imageRequestPricing(route.provider, route.model)?.priceImages(images);
  } catch { /* a route may disappear between steps */ }
  if (!Array.isArray(prices) || prices.length !== images.length || prices.some(p =>
    !Number.isFinite(p?.visualTokens) || p.visualTokens < 0 || typeof p.text !== 'string')) return estimate(msg);
  let i = 0;
  const content = msg.content.map(b => b.type === 'image' ? { type: 'text', text: prices[i++].text } : b);
  return estimate({ ...msg, content }) + prices.reduce((n, p) => n + p.visualTokens, 0);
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
  let comfortSeen = false, nudged = false, imageNudged = false, retainedSeen = false, criticalCount = 0, lastCritical;
  const estimate = msg => measured ? tokenMeter.estimateMessage?.(msg) ?? 0 : 0;
  const registrations = new Set();
  function account(msg, images, cost) {
    const source = msg.source;
    if (own(source)) {
      if (source.layer === 'image-selection') {
        // A picture-only edit starts a new image span, never a new text span.
        newImages = 0;
        imageNudged = false;
      }
      if (notice(source) && (source.reason === 'image' || source.reason === 'both')) imageNudged = true;
      if (source.reason === 'image') return;
      if (source.layer === 'nudge') {
        // Older nudges already requested a fold soon, regardless of which
        // threshold triggered them. Only an explicit comfort check is softer.
        if (source.level === 'comfort') comfortSeen = true;
        else nudged = true;
      }
      if (source.layer === 'pressure') {
        if (source.retained) { retainedSeen = true; return; }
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
    if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      const calls = msg.content.filter(b => b.type === 'tool-call');
      const updates = calls.filter(c => c.name === 'focus_equate');
      if (updates.length) {
        for (const c of updates) registrations.add(c.id);
        if (updates.length === calls.length) return;
        // The measured node includes the registration. Count only its
        // independent siblings as new work, without changing the total bill.
        cost = estimate({ ...msg, content: msg.content.filter(b => !updates.includes(b)) });
      }
    }
    if (msg.role === 'tool' && registrations.delete(msg.toolCallId)) return;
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
    const images = visibleImages(msg);
    const cost = measured ? estimateUncommitted(msg, estimate, llm, header?.config ?? session.requestHeader?.()?.config) : 0;
    imageCount += images;
    tokens += cost;
    account(msg, images, cost);
  }
  return { stats: { tokens, budget, imageCount }, newImages, work, comfortSeen, nudged, imageNudged, retainedSeen, criticalCount, lastCritical };
}

// Cleanup is independent of reminder pacing and may reclaim superseded layers
// even if there is no new work to fold.
export function measurePressure(options) {
  const { stats } = inspectPressure(options);
  return { ...stats, ...classify(contextLevel(stats, options.config), stats.imageCount >= options.config.imageLimit) };
}

export function evaluatePressure(options) {
  const { session, incoming = [], config, lastLayerIdx = -1, onDiagnostic } = options;
  if (incoming.some(msg => notice(msg.source))) return null;
  const { stats, work, newImages, comfortSeen, nudged, imageNudged, retainedSeen, criticalCount, lastCritical } = inspectPressure(options);
  const { tokens, budget, imageCount } = stats;
  // The surface boundary comes from verified fold receipts, not from a guess
  // based on text. Never charge the new-work quota for our own projections.
  const minimum = lastLayerIdx < 0 ? 1 : Math.min(2048, Math.ceil(budget / 100));
  const enough = work >= minimum || (lastLayerIdx < 0 && newImages > 0);
  const images = !imageNudged && newImages > 0 && imageCount >= config.imageLimit;
  let context = contextLevel(stats, config);
  const retained = !enough && context === 'critical' && lastLayerIdx >= 0 && !lastCritical && !retainedSeen
    && own(options.evs[lastLayerIdx]?.data?.source);
  if (!retained) {
    if (!enough) context = null;
    else if (context === 'critical') {
      // One critical escalation and at most one retry after another 5% of B.
      if (lastCritical && (criticalCount >= 2 || tokens - lastCritical.tokens < Math.ceil(budget / 20))) context = null;
    } else if (nudged || lastCritical || retainedSeen || (context === 'comfort' && comfortSeen)) context = null;
  }
  const { level, reason } = classify(context, images);
  if (!level) return null;
  const result = { level, reason, tokens, imageCount, ...(retained && { retained }), ...(Number.isFinite(budget) ? { budget } : {}) };
  onDiagnostic?.({ event: level === 'critical' ? 'pressure' : 'nudged', sessionId: session.id, ...result });
  return result;
}
