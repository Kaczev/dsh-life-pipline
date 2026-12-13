/** Minimal AgentToolRegistry test double with DSH's scoped lookup semantics. */
export class FakeAgentToolRegistry {
  #tools = new Map();
  #visible = new WeakMap();

  register(tool) {
    if (this.#tools.has(tool.name)) throw new Error(`duplicate tool: ${tool.name}`);
    this.#tools.set(tool.name, tool);
    return () => { if (this.#tools.get(tool.name) === tool) this.#tools.delete(tool.name); };
  }

  get(name, agent) {
    if (agent !== undefined && this.#visible.get(agent)?.has(name) !== true) return undefined;
    return this.#tools.get(name);
  }

  getAll(agent) {
    const tools = [...this.#tools.values()];
    if (agent === undefined) return tools;
    const visible = this.#visible.get(agent);
    return visible === undefined ? [] : tools.filter(tool => visible.has(tool.name));
  }

  set(agent, names) {
    const unknown = names.filter(name => !this.#tools.has(name));
    if (unknown.length) throw new Error(`cannot add unregistered tools ${unknown.join(', ')}`);
    this.#visible.set(agent, new Set(names));
  }
}
