import { renderSceneEntries } from './model-list.mjs';

export const RECOLLECTION_PROMPT = `## Recollections

Scenes hold experiences, context and thoughts worth keeping by topic. Save what matters. At the scene limit, consolidate or discard less useful material before adding a scene.

If a request depends on earlier details missing from context, use the catalog to consult the matching scene before answering or asking again. A passing mention needs no lookup.

For a one-off lookup, read without switching; select for ongoing work. Leave when the topic changes, even without a replacement.`;

const idFormat = 'Up to 32 lowercase ASCII letters or digits with single internal hyphens.';
const flag = description => ({ type: 'boolean', const: true, description });
const defines = {
  scene: {
    description: 'Pass scene alone to read without switching, or an empty scene alone to leave. Add description to create or revise. Add select with or without description to switch. Delete an empty scene with scene and remove only.',
    parameters: limit => ({
      type: 'object', additionalProperties: false, required: ['scene'], properties: {
        scene: { type: 'string', description: `Scene ID. ${idFormat}` },
        description: { type: 'string', description: `Scope and relevance, up to ${limit} characters.` },
        select: flag('Make this scene current.'),
        remove: flag('Delete this scene.'),
      },
    }),
  },
  recollection: {
    description: 'Write id and text in the current scene to create or replace an entry. Delete with id and remove only.',
    parameters: limit => ({
      type: 'object', additionalProperties: false, required: ['id'], properties: {
        id: { type: 'string', description: `Entry ID within this scene. ${idFormat}` },
        text: { type: 'string', description: `Full entry, up to ${limit} characters.` },
        kind: { type: 'string', enum: ['recollection', 'thought'], description: 'recollection records experience or context; thought records your idea, not a fact. Omit to keep the existing kind or default to recollection.' },
        remove: flag('Delete this entry.'),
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
