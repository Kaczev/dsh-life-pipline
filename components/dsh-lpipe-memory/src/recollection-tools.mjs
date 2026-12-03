import { renderSceneEntries } from './model-list.mjs';

export const RECOLLECTION_PROMPT = `## Recollections
Scenes hold topic-specific experiences, context, and thoughts worth carrying into future conversations. Create or update a scene when there is something worth retaining.

When a request returns to a topic and depends on earlier details not already in context, check the scene catalog and consult the matching scene before answering or asking the user to repeat those details. A passing mention does not require a lookup. Read without selecting for a one-off lookup; select when continuing work on the topic. Leave the active scene when the conversation moves away from it, even if there is no replacement.

At the scene limit, consolidate or discard lower-value material to make room without exceeding the limit.`;

const idFormat = 'Lowercase alphanumeric with optional single hyphens, up to 32 characters.';
const flag = description => ({ type: 'boolean', const: true, description });
const defines = {
  scene: {
    description: 'Pass `scene` alone to read its entries without switching. Add `description` to create a scene or replace its description. Use `select: true` to make the scene current for this conversation, with or without `description`. Pass an empty `scene` by itself to clear the selection. To delete an empty scene, pass only `scene` and `remove: true`.',
    parameters: limit => ({
      type: 'object', additionalProperties: false, required: ['scene'], properties: {
        scene: { type: 'string', description: `Short scene ID. ${idFormat} An empty string means no scene.` },
        description: { type: 'string', description: `Full catalog description of what the scene covers and when it is relevant. Limit: ${limit} characters.` },
        select: flag('Whether to make this the current scene for the conversation.'),
        remove: flag('Whether to delete the named scene.'),
      },
    }),
  },
  recollection: {
    description: 'Write to the current scene. Pass `id` and `text` to create or replace an entry, with optional `kind`. To delete an entry, pass only `id` and `remove: true`.',
    parameters: limit => ({
      type: 'object', additionalProperties: false, required: ['id'], properties: {
        id: { type: 'string', description: `Short, descriptive entry ID scoped to the current scene. ${idFormat}` },
        text: { type: 'string', description: `Full entry text. Limit: ${limit} characters.` },
        kind: { type: 'string', enum: ['recollection', 'thought'], description: '`recollection` records an experience or context from the situation. `thought` records an idea the assistant had in that situation, not a fact about it. If omitted, a new entry defaults to `recollection` and an existing entry keeps its kind.' },
        remove: flag('Whether to delete the named entry from the current scene.'),
      },
    }),
  },
};

export function createRecollectionTool(kind, service) {
  const { description, parameters } = defines[kind];
  const limitField = kind === 'scene' ? 'maxDescriptionLength' : 'maxTextLength';
  return { name: `memory_${kind}`, description,
    get parameters() { return parameters(service.modelTextLimit('recollections', limitField)); },
    execute(input, exec) {
      const args = { ...input };
      const fields = kind === 'scene' ? ['description'] : ['kind', 'text'];
      for (const field of fields) {
        if (args[field] === '') delete args[field];
      }
      return service.recall(kind, args, exec?.agent, exec?.signal);
    },
    output: { schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      render: (_, result) => [{ type: 'text', text: !result.ok ? `Memory error (${result.code}): ${result.message}`
        : result.outcome === 'exited' ? 'No scene is selected.'
        : result.entries ? renderSceneEntries('scene-recollections', result.scene, result.entries)
        : `${kind === 'scene' ? 'Scene' : 'Entry'} ${result.outcome}: ${result.id ?? result.scene}.` }],
    },
  };
}
