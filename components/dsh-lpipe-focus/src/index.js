import { join } from 'node:path';
import { createAgentToolRegistrar, isMainSession, registerMainSection, withAgentToolRegistry } from 'dsh-life-core/main-session';
import { registerDependencies } from 'dsh-life-core/dependencies';
import { appendDiagnostic, DIAGNOSTIC_MAX_BYTES } from 'dsh-life-core/diagnostics';
import { focusRoot, loadConfig, saveConfig } from './config.mjs';
import { createFocusRpcHandler, registerFocusRpc } from './rpc.mjs';
import { FOCUS_PROMPT_ORDER, FOCUS_PROMPT_SECTION_NAME, FOCUS_SYSTEM_PROMPT } from './prompt.mjs';
import { createFocusEquateTool, FOCUS_TOOL_NAME } from './tools.mjs';
import { READ_TOOL_NAME } from './sources.mjs';
import { createRecallTool } from './recall.mjs';
import { createCacheProtection } from './cache.mjs';
import { createPreStepHandler, preflightFold } from './surface.mjs';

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
  const names = [FOCUS_TOOL_NAME, READ_TOOL_NAME];
  const focusEnabled = agent => {
    const registry = toolRegistrar?.registry;
    if (!names.every(name => registry?.get(name))) return false;
    const enabled = allowed(agent);
    try {
      if (names.some(name => Boolean(registry.get(name, agent)) !== enabled)) {
        registry.set(agent, enabled ? names : []);
      }
      return enabled && names.every(name => registry.get(name, agent));
    } catch {
      return false;
    }
  };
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

  const cache = createCacheProtection(ctx, { root, allowed: focusEnabled, loadConfig: () => loadConfig(root), onDiagnostic: writeDiagnostic });
  const services = () => ({
    cache,
    sessions: ctx.get?.('sessions'),
    systemPrompt: ctx.get?.('systemPrompt'),
    tokenMeter: ctx.get?.('tokenMeter'),
    attachments: ctx.get?.('attachments'),
    llm: ctx.get?.('llm'),
    compaction: ctx.get?.('compaction'),
  });
  const preStep = createPreStepHandler({
    services,
    loadConfig: () => loadConfig(root),
    allowed: focusEnabled,
    now,
    onDiagnostic: writeDiagnostic,
  });

  // A creation listener can be skipped, and a child acquires its owner after creation.
  // The inbox claim is synchronous and precedes ToolStep.capture; pre-step is too late.
  ctx.on?.('agent/inbox/claimed', ({ agent }) => { focusEnabled(agent); });
  ctx.on?.('agent/pre-step', preStep, { prepend: true });

  ctx.inject(['tools', 'agents'], (toolsCtx) => {
    const tool = createFocusEquateTool({ onDiagnostic: writeDiagnostic, services, preflight: preflightFold });
    toolsCtx.effect(() => {
      const registrar = createAgentToolRegistrar(toolsCtx, internals.AgentToolRegistry);
      toolRegistrar = registrar;
      try {
        registerFocusTool(registrar, tool, allowed);
        registerFocusTool(registrar, createRecallTool({ services }), allowed);
      } catch (error) {
        if (toolRegistrar === registrar) toolRegistrar = undefined;
        registrar.dispose();
        writeDiagnostic({ event: 'tool-registration-error', message: String(error?.message ?? error) });
        return;
      }
      return () => { if (toolRegistrar === registrar) toolRegistrar = undefined; registrar.dispose(); };
    });
  });

  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.effect(() => registerMainSection(promptCtx, {
      name: FOCUS_PROMPT_SECTION_NAME,
      order: FOCUS_PROMPT_ORDER,
      interpolate: false,
      text: FOCUS_SYSTEM_PROMPT,
    }, focusEnabled));
  });

  ctx.inject(['connection'], (connectionCtx) => {
    const handle = createFocusRpcHandler({
      cache,
      load: () => loadConfig(root),
      save: (patch) => saveConfig(patch, root),
      onScopeChanged: () => toolRegistrar?.refresh(),
    });
    connectionCtx.effect(() => registerFocusRpc(connectionCtx, handle));
  });
}
