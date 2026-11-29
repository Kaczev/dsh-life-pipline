import { renderEntries } from './model-list.mjs';
import { MEMORY_ID_PATTERN } from './store.mjs';

const idField = description => ({ type: 'string', minLength: 1, maxLength: 32, pattern: MEMORY_ID_PATTERN, description });
const branch = (properties, required = []) => ({
  type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}),
});

export function parameters(kind) {
  const wish = kind === 'wishes';
  return {
    type: 'object',
    oneOf: [
      ...(wish ? [branch({})] : []),
      branch({
        action: { const: 'update', description: wish ? 'Create an entry or replace its text.' : 'Create a setting or replace its text.' },
        id: idField(wish ? 'Use the exact ID of the entry to replace. For a new entry, choose a short kebab-case ID without the reserved ui- prefix.' : 'Exact ID of an existing setting, or a short, descriptive kebab-case ID for a new one. The `ui-` prefix is reserved for IDs assigned by the settings page.'),
        text: { type: 'string', minLength: 1, maxLength: 500, description: wish ? 'The full text to store, not a description of the edit. The configured length limit may be lower than the schema maximum.' : 'Full text to store, not editing instructions. The configured length limit may be lower than the schema maximum.' },
      }, ['action', 'id', 'text']),
      branch({
        action: { const: 'remove', description: wish ? 'Delete an entry.' : 'Delete a setting.' },
        id: idField(wish ? 'The exact ID of the entry to delete, including its ui- prefix if present.' : 'Exact ID of the setting to delete, including its `ui-` prefix if present.'),
      }, ['action', 'id']),
    ],
  };
}

const toolInfo = {
  wishes: ['memory_wish', 'Call with no arguments to read the current wish list. Use update to add or replace an entry, or remove to delete one. Each successful call returns the current list.'],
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
    name, description, parameters: parameters(kind),
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      render: (_input, result) => [{ type: 'text', text: renderResult(kind, result) }],
    },
    execute: (input, exec) => service.tool(kind, input, exec?.agent, exec?.signal),
  };
}
