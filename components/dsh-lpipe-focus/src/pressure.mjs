import { FOCUS_SOURCE_KIND } from './render.mjs';

// DSH records adapter defaults in the durable request header. Mirror the default
// compaction-basic policy, not any private per-model overrides in the host.
export function estimateBudget(session, _llm) {
  const context = session.requestContext?.();
  const route = session.requestHeader?.()?.config;
  const capacity = context?.contextWindow;
  if (!Number.isSafeInteger(capacity) || capacity <= 0) return Infinity;
  const available = capacity - (route?.maxTokens ?? 0);
  if (!Number.isSafeInteger(available) || available <= 0) return Infinity;
  const trigger = Math.floor(Math.min(capacity * 0.8, available - 65_536));
  // Smaller routes need custom headroom. When the default policy cannot run,
  // use a conservative fraction of the remaining message budget instead.
  return trigger > Math.floor(available * 0.16) ? trigger : Math.max(1, Math.floor(available * 0.7));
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

function inspectPressure({ session, incoming = [], evs, lastLayerIdx = -1, tokenMeter, llm, onDiagnostic }) {
  const budget = estimateBudget(session, llm);
  let measured;
  try { measured = tokenMeter?.measure?.(session); }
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
