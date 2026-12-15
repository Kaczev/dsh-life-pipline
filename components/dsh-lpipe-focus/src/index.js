import { join } from 'node:path';
import { createAgentToolRegistrar, isMainSession, registerMainSection, withAgentToolRegistry } from 'dsh-life-core/main-session';
import { registerDependencies } from 'dsh-life-core/dependencies';
import { appendDiagnostic, DIAGNOSTIC_MAX_BYTES } from 'dsh-life-core/diagnostics';
import { focusRoot, loadConfig, saveConfig } from './config.mjs';
import { createFocusRpcHandler, registerFocusRpc } from './rpc.mjs';
import { FOCUS_PROMPT_ORDER, FOCUS_PROMPT_SECTION_NAME, FOCUS_SYSTEM_PROMPT } from './prompt.mjs';
import { createFocusEquateTool, FOCUS_TOOL_NAME } from './tools.mjs';
import { createPreStepHandler, preflightFold } from './surface.mjs';
import { ImageCatalog } from './images.mjs';

export const name = 'dsh-lpipe-focus';

export function createFocusSessionGate(root, rootOf) {
  return (agent) => {
    if (!agent || typeof agent !== 'object') return false;
    try {
      const owner = rootOf(agent);
      if (!owner?.session?.id) return false;
      const config = loadConfig(root);
      return (owner === agent || config.includeSubagents) && (config.allSessions || isMainSession(owner.session.id));
    } catch {
      // The host rejects stale agents and sessions outside its managed tree.
      return false;
    }
  };
}

export function registerFocusTool(registrar, tool, allowed) {
  return registrar.register(tool, allowed, { denialMessage: `${tool.name} is not enabled for this session` });
}

export function apply(ctx, options = {}, internals = {}) {
  if (typeof internals.AgentToolRegistry !== 'function') {
    return withAgentToolRegistry(internals, AgentToolRegistry => apply(ctx, options, { ...internals, AgentToolRegistry }));
  }
  registerDependencies(ctx);
  const root = options.root ?? focusRoot();
  let rootOf;
  let toolRegistrar;
  ctx.inject(['subagents'], (scopeCtx) => {
    scopeCtx.effect(() => {
      rootOf = agent => scopeCtx.subagents.rootOf(agent);
      toolRegistrar?.refresh();
      return () => { rootOf = undefined; toolRegistrar?.refresh(); };
    });
  });
  const allowed = options.allowed ?? createFocusSessionGate(root, agent => rootOf?.(agent));
  const now = options.now ?? (() => Date.now());
  const diagnosticPath = join(root, 'focus.jsonl');

  const writeDiagnostic = (entry) => {
    try {
      // A valid fold can exceed the normal rolling budget. Fit its whole UTF-8 line.
      const maxBytes = entry.event === 'folded'
        ? Math.max(DIAGNOSTIC_MAX_BYTES, Buffer.byteLength(JSON.stringify(entry), 'utf8') + 1)
        : undefined;
      appendDiagnostic(diagnosticPath, entry, maxBytes);
    } catch {
      /* never disrupt the main conversation on diagnostic write errors */
    }
  };

  writeDiagnostic({ event: 'loaded', root });

  const services = () => ({
    tokenMeter: ctx.get?.('tokenMeter'),
    attachments: ctx.get?.('attachments'),
    llm: ctx.get?.('llm'),
  });
  const preStep = createPreStepHandler({
    services,
    loadConfig: () => loadConfig(root),
    allowed(agent) {
      // DSH records a child's live owner only after agent/created has returned.
      // Reconcile this component's single tool before the step builds its request.
      const registry = toolRegistrar?.registry;
      if (!registry) return false;
      const enabled = allowed(agent);
      if (Boolean(registry.get(FOCUS_TOOL_NAME, agent)) !== enabled) {
        registry.set(agent, enabled ? [FOCUS_TOOL_NAME] : []);
      }
      return enabled;
    },
    now,
    onDiagnostic: writeDiagnostic,
  });

  if (typeof ctx.on === 'function') {
    ctx.on('agent/pre-step', preStep, { prepend: true });
    // Optional Cordis bridge. Resolve a whole batch against the same durable
    // order used by the legend, even after a fold hides the original messages.
    ctx.on('lpipe-focus/image-resolver', agent => {
      if (!allowed(agent)) return;
      return async ids => {
        const events = await agent.session.readEvents();
        if (!allowed(agent)) return;
        const catalog = new ImageCatalog();
        for (const event of events) catalog.observe(event);
        return ids.map(id => catalog.byId.get(id));
      };
    });
  }

  ctx.inject(['tools', 'agents'], (toolsCtx) => {
    const tool = createFocusEquateTool({ onDiagnostic: writeDiagnostic, services, preflight: preflightFold });
    toolsCtx.effect(() => {
      const registrar = createAgentToolRegistrar(toolsCtx, internals.AgentToolRegistry);
      toolRegistrar = registrar;
      registerFocusTool(registrar, tool, allowed);
      return () => { if (toolRegistrar === registrar) toolRegistrar = undefined; registrar.dispose(); };
    });
  });

  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.effect(() => registerMainSection(promptCtx, {
      name: FOCUS_PROMPT_SECTION_NAME,
      order: FOCUS_PROMPT_ORDER,
      interpolate: false,
      text: FOCUS_SYSTEM_PROMPT,
    }, allowed));
  });

  ctx.inject(['connection'], (connectionCtx) => {
    const handle = createFocusRpcHandler({
      load: () => loadConfig(root),
      save: (patch) => saveConfig(patch, root),
      onScopeChanged: () => toolRegistrar?.refresh(),
    });
    connectionCtx.effect(() => registerFocusRpc(connectionCtx, handle));
  });
}
