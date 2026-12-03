import { renderEntries } from './model-list.mjs';

function parameters(kind, limit) {
  // Both the Native schema and the PTC SDK use this shape; the store checks field combinations.
  return {
    type: 'object',
    additionalProperties: false,
    ...(kind === 'settings' ? { required: ['action', 'id'] } : {}),
    properties: {
      action: { type: 'string', enum: ['update', 'remove'], description: 'Operation to perform.' },
      id: { type: 'string', description: 'Exact ID of an existing entry, or a new lowercase alphanumeric ID with optional single hyphens, up to 32 characters. The `ui-` prefix is reserved for IDs assigned by the settings page.' },
      text: { type: 'string', description: `Full entry text. Limit: ${limit} characters.` },
    },
  };
}

const toolInfo = {
  wishes: ['memory_wish', 'Call with no arguments to read the current wish list. To add or replace an entry, pass `action: "update"` with `id` and `text`. To delete an entry, pass `action: "remove"` with `id`. Each successful call returns the current list.'],
  settings: ['memory_setting', 'Read the current settings from context. To create or replace a setting, pass `action: "update"` with `id` and `text`. To delete a setting, pass `action: "remove"` with `id`.'],
};

function renderResult(kind, result) {
  const parts = [];
  if (!result.ok) {
    parts.push(`Memory error (${result.code}): ${result.message}`);
    if (result.field !== undefined) parts.push(`Field: ${result.field}`);
    if (result.limit !== undefined) parts.push(`Limit: ${result.limit}`);
  } else if (result.outcome) {
    const label = kind === 'wishes' ? 'Wish' : 'Setting';
    if (result.text !== undefined) {
      parts.push(`${label} ${result.outcome}.`, renderEntries('saved-setting', [result]));
    } else {
      parts.push(`${label} ${result.outcome}. [id: ${result.id}]`);
    }
  }
  if (Array.isArray(result.wishes)) parts.push(renderEntries('current-wishes', result.wishes));
  return parts.join('\n');
}

export function createMemoryTool(kind, service) {
  const [name, description] = toolInfo[kind];
  return {
    name, description,
    // The host projects this schema when describing the tool to the model.
    get parameters() { return parameters(kind, service.modelTextLimit(kind)); },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      render: (_input, result) => [{ type: 'text', text: renderResult(kind, result) }],
    },
    execute: (input, exec) => service.tool(kind, input, exec?.agent, exec?.signal),
  };
}
