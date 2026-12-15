import { createAgentToolRegistrar, isMainSession, registerMainTool, registerMainSection, withAgentToolRegistry } from 'dsh-life-core/main-session';
import { createSettingsFeedback } from './feedback.mjs';
import { appendDiagnostic } from 'dsh-life-core/diagnostics';
import { join } from 'node:path';

import { describeActivity, lastActivityAt } from 'dsh-life-core/session';

import { createRunner, createWakeDelivery, statusReader } from './runner.mjs';
import { createWakeRpcHandler, registerWakeRpc } from './rpc.mjs';
import { createWakeTools } from './tools.mjs';
import { homeDir } from './state.mjs';

export const name = 'dsh-lpipe-wake';

function loggerFor(ctx) {
  const logger = typeof ctx?.logger === 'function' ? ctx.logger(name) : ctx?.logger;
  return {
    info: (text) => logger?.info?.(text),
    warn: (text) => logger?.warn?.(text),
  };
}

/**
 * Wake pipeline, in two independent halves:
 *
 * - natural: after the main session has been quiet for the default interval,
 *   inject one notice so a turn starts on its own.
 * - manual: fire the moments I planned myself, each carrying its reason.
 *
 * The main session comes from the series' common settings, never from here.
 */
import { registerDependencies } from 'dsh-life-core/dependencies';

export function apply(ctx, _config = {}, internals = {}) {
  if (typeof internals.AgentToolRegistry !== 'function') {
    return withAgentToolRegistry(internals, AgentToolRegistry => apply(ctx, _config, { ...internals, AgentToolRegistry }));
  }
  registerDependencies(ctx);
  const log = loggerFor(ctx);

  let runner = null;
  let delivery = null;
  let sessions = null;
  const feedback = createSettingsFeedback({
    snapshot: () => runner?.snapshot() ?? {}, allowed: isMainSession,
  });
  ctx.on('agent/pre-step', (payload, next) => feedback.beforeStep(payload, next));

  ctx.inject(['sessions'], (sessionsCtx) => {
    sessions = () => sessionsCtx.sessions;
  });

  ctx.inject(['sessionController'], (sessionCtx) => {
    const controller = sessionCtx.sessionController;
    const current = createWakeDelivery(controller);
    delivery = current;

    runner = createRunner({
      statusOf: statusReader(controller),
      // The main session's own log answers "when did the conversation last
      // end"; the sessions service is read lazily so a late mount still works.
      activityOf: (sessionId) => lastActivityAt(sessions?.(), sessionId),
      // One line per change of mind, so a wrong number can be traced back to
      // what the tick actually saw instead of guessed at.
      probe: (record) => {
        try {
          appendDiagnostic(join(homeDir(), 'probe.jsonl'), {
            ...record,
            ...describeActivity(sessions?.(), record.sessionId),
          });
        } catch { /* diagnostics never break the engine */ }
      },
      deliver: (request) => current.deliver(request),
      log,
    });
    runner.start();

    sessionCtx.effect(() => () => {
      current.dispose();
      if (delivery === current) delivery = null;
      runner?.dispose();
      runner = null;
    }, 'dsh-lpipe-wake: engine teardown');
  });

  ctx.inject(['connection'], (connectionCtx) => {
    const handle = createWakeRpcHandler({
      onChanged: () => feedback.changed(),
      runner: {
        snapshot: () => runner?.snapshot() ?? {},
        setIntervalMs: (ms) => runner?.setIntervalMs(ms),
        setHeartbeatMs: (ms) => runner?.setHeartbeatMs(ms),
        setNaturalEnabled: (on) => runner?.setNaturalEnabled(on),
        setManualEnabled: (on) => runner?.setManualEnabled(on),
        setNaturalLock: (until) => runner?.setNaturalLock(until),
        planWake: (plan) => runner?.planWake(plan),
        cancelWake: (id, source) => runner?.cancelWake(id, source),
        tick: async () => { await runner?.tick(); },
      },
    });
    try {
      registerWakeRpc(connectionCtx, handle);
    } catch (error) {
      log.warn(`[life-wake] settings bridge unavailable: ${error?.message ?? error}`);
    }
  });

  ctx.inject(['tools', 'agents'], (toolsCtx) => {
    const tools = createWakeTools({
      runner: {
        snapshot: () => runner?.snapshot() ?? {},
        planWake: (plan) => runner?.planWake(plan),
        cancelWake: (id, source) => runner?.cancelWake(id, source),
        setNaturalLock: (until) => runner?.setNaturalLock(until),
      },
    });
    toolsCtx.effect(() => {
      const registrar = createAgentToolRegistrar(toolsCtx, internals.AgentToolRegistry);
      for (const tool of tools) {
        try { registerMainTool(registrar, tool); }
        catch (error) { log.warn(`[life-wake] could not register ${tool.name}: ${error?.message ?? error}`); }
      }
      return () => registrar.dispose();
    });
  });

  ctx.inject(['systemPrompt'], (promptCtx) => {
    try {
      registerMainSection(promptCtx, {
        name: 'dsh-lpipe-wake',
        order: 705,
        interpolate: false,
        text: [
          '## Waking on your own',
          'A wake starts a turn. It never sends a message for you. If you intend to reach someone, send the message yourself when you wake.',
          '（自己醒来）follows inactivity. Activity can postpone it. Nothing is required.',
          '（主动醒来）marks a planned wake and includes your note. You may change your mind. You may use wake in any turn to return at a chosen time or after a delay, even without a task or user request.',
          'Each kind fires only when enabled and idle. A saved plan may be disabled. In wake turns, do not use ask_user_question.',
        ].join('\n\n'),
      });
    } catch (error) {
      log.warn(`[life-wake] system prompt guidance unavailable: ${error?.message ?? error}`);
    }
  });

  ctx.effect(() => () => {
    delivery?.dispose();
  }, 'dsh-lpipe-wake: notice delivery teardown');
}
