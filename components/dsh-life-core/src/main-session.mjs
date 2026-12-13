import { readFileSync } from 'node:fs';
import { configPath } from './paths.mjs';

const scopeRefreshers = new Set();

/** Load DSH's registry at runtime; tests inject a structural test implementation. */
export function withAgentToolRegistry(internals, mount) {
  if (typeof internals?.AgentToolRegistry === 'function') return mount(internals.AgentToolRegistry);
  return import('@deepseek-ai/dsh-tools/pipeline').then(({ AgentToolRegistry }) => mount(AgentToolRegistry));
}

/** Re-evaluate every Lpipe Agent tool after a shared scope setting changes. */
export function refreshAgentToolScopes() {
  for (const refresh of [...scopeRefreshers]) {
    try { refresh(); } catch { /* a stale Agent must not break a settings save */ }
  }
}

/** One AgentToolRegistry for a component, with an authorization check at execution. */
export function createAgentToolRegistrar(ctx, AgentToolRegistry) {
  if (typeof AgentToolRegistry !== 'function') throw new TypeError('AgentToolRegistry constructor is required');
  const registry = new AgentToolRegistry();
  const policies = new Map();
  const disposers = new Map();
  let disposed = false;

  const sync = agent => {
    if (!agent || typeof agent !== 'object' || disposed) return;
    const names = [];
    for (const [name, allowed] of policies) {
      try { if (allowed(agent)) names.push(name); } catch { /* fail closed */ }
    }
    try { registry.set(agent, names); }
    catch {
      try { registry.set(agent, []); } catch { /* ignore an Agent disposed during reconciliation */ }
    }
  };
  const refresh = () => {
    let agents = [];
    try { agents = ctx.agents?.list?.() ?? []; } catch { /* fail closed until the next event */ }
    for (const agent of agents) sync(agent);
  };
  const removeIncluded = ctx.tools.include(registry);
  const removeCreated = ctx.on?.('agent/created', ({ agent } = {}) => sync(agent));
  scopeRefreshers.add(refresh);
  refresh();

  return {
    registry,
    refresh,
    register(tool, allowed, { denialMessage = `${tool.name} is not enabled for this session`, executeDenied } = {}) {
      if (disposed) throw new Error('Agent tool registrar is disposed');
      if (typeof allowed !== 'function') throw new TypeError('Agent tool policy must be a function');
      const descriptors = Object.getOwnPropertyDescriptors(tool);
      descriptors.execute = { ...descriptors.execute, value(args, exec) {
        if (!allowed(exec?.agent)) {
          if (executeDenied) return executeDenied(args, exec);
          throw new Error(denialMessage);
        }
        return tool.execute(args, exec);
      } };
      const wrapped = Object.create(Object.getPrototypeOf(tool), descriptors);
      const unregister = registry.register(wrapped);
      policies.set(tool.name, allowed);
      disposers.set(tool.name, unregister);
      refresh();
      return () => {
        if (disposers.get(tool.name) !== unregister) return;
        disposers.delete(tool.name);
        policies.delete(tool.name);
        unregister();
        refresh();
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      scopeRefreshers.delete(refresh);
      try { removeCreated?.(); } finally {
        try {
          for (const unregister of disposers.values()) unregister();
        } finally {
          disposers.clear();
          policies.clear();
          removeIncluded?.();
        }
      }
    },
  };
}

/** Fail closed without creating directories or inheriting a parent's identity. */
export function mainSessionId() {
  try { return String(JSON.parse(readFileSync(configPath(), 'utf8'))?.mainSessionId ?? '').trim(); }
  catch { return ''; }
}
export function isMainSession(subject) {
  const id = typeof subject === 'string' ? subject : subject?.id;
  const main = mainSessionId();
  return Boolean(main && typeof id === 'string' && id === main);
}
export function registerMainTool(registrar, tool, allowed = isMainSession) {
  return registrar.register(tool, allowed, {
    denialMessage: 'Lpipe tools are available only in the configured main session',
  });
}
export function registerMainSection(ctx, section, allowed = isMainSession) {
  const text = section.text;
  return ctx.systemPrompt.section({...section, text: context => allowed(context?.scope)
    ? (typeof text === 'function' ? text(context) : text) : ''});
}
