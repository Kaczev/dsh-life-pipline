import { registerDependencies } from 'dsh-life-core/dependencies';
import { homeDir } from 'dsh-life-core/internal/paths';
import { createAgentToolRegistrar, mainSessionId, isMainSession, registerMainSection, withAgentToolRegistry } from 'dsh-life-core/main-session';
import { SETTING_PROMPT, WISH_PROMPT } from './prompt.mjs';
import { createMemoryService, registerMemoryRpc } from './service.mjs';
import { createSettingsHandlers } from './settings-context.mjs';
import { createReviewRunner } from './review.mjs';
import { openMemoryStore } from './store.mjs';
import { createMemoryTool } from './tools.mjs';
import { createRecollectionTool, RECOLLECTION_PROMPT } from './recollection-tools.mjs';

export const name = 'dsh-lpipe-memory';
export const inject = [];

export function apply(ctx, options = {}, internals = {}) {
  if (typeof internals.AgentToolRegistry !== 'function') {
    return withAgentToolRegistry(internals, AgentToolRegistry => apply(ctx, options, { ...internals, AgentToolRegistry }));
  }
  registerDependencies(ctx);
  const isMain = options.isMain ?? isMainSession;
  let toolRegistrar;
  let rootOf;
  ctx.inject(['subagents'], scopeCtx => {
    scopeCtx.effect(() => {
      rootOf = agent => scopeCtx.subagents.rootOf(agent);
      toolRegistrar?.refresh();
      return () => { rootOf = undefined; toolRegistrar?.refresh(); };
    });
  });
  const allowedInState = (kind, state, agent) => {
    if (!state?.[kind]?.enabled || !agent || typeof agent !== 'object') return false;
    try {
      const root = rootOf?.(agent);
      return root === agent && Boolean(root.session?.id) &&
        ((state.allSessions && state.sharedLists[kind]) || isMain(root.session.id));
    } catch {
      return false;
    }
  };
  const warn = error => {
    const logger = typeof ctx.logger === 'function' ? ctx.logger(name) : ctx.logger;
    logger?.warn?.(`Memory: ${String(error)}`);
  };
  const service = createMemoryService({ opened: openMemoryStore(options.home ?? homeDir()), allowedInState, warn,
    onScopeChanged: () => toolRegistrar?.refresh() });
  ctx.effect(() => () => service.close());
  ctx.inject(['sessionController'], host => {
    if (!host.sessionController) return;
    const runner = createReviewRunner({ current: service.readCurrent, advance: service.advanceReview, mainId: options.mainId ?? mainSessionId, controller: host.sessionController, warn });
    host.effect(() => { runner.start(); return () => runner.dispose(); });
  });
  const settings = createSettingsHandlers({
    allowedInState,
    current: async () => {
      try { return await service.readCurrent(); }
      catch { return undefined; } // Leave history untouched if the store cannot be read.
    },
  });
  ctx.on('agent/pre-step', settings.preStep, { prepend: true });
  ctx.inject(['tools', 'agents'], toolsCtx => {
    toolsCtx.effect(() => {
      const registrar = createAgentToolRegistrar(toolsCtx, internals.AgentToolRegistry);
      toolRegistrar = registrar;
      const register = (kind, tool) => registrar.register(tool, agent => service.allowed(kind, agent), {
        // Memory's executor returns its established not_available result and rechecks authorization.
        executeDenied: (args, exec) => tool.execute(args, exec),
      });
      for (const kind of ['wishes', 'settings']) register(kind, createMemoryTool(kind, service));
      for (const kind of ['scene', 'recollection']) register('recollections', createRecollectionTool(kind, service));
      void service.readCurrent().then(() => registrar.refresh(), () => {});
      return () => { if (toolRegistrar === registrar) toolRegistrar = undefined; registrar.dispose(); };
    });
  });
  ctx.inject(['systemPrompt'], promptCtx => {
    for (const [kind, text] of [['wishes', WISH_PROMPT], ['settings', SETTING_PROMPT], ['recollections', RECOLLECTION_PROMPT]]) {
      promptCtx.effect(() => registerMainSection(promptCtx, {
        name: `${name}/${kind}`, order: 220, interpolate: false, text,
      }, subject => service.allowed(kind, subject)));
    }
  });
  ctx.inject(['connection'], connectionCtx => {
    connectionCtx.effect(() => registerMemoryRpc(connectionCtx, service.rpc));
  });
}
