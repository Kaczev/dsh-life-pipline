export const FOCUS_PROMPT_SECTION_NAME = 'dsh-lpipe-focus';
export const FOCUS_PROMPT_ORDER = 712;

export const FOCUS_SYSTEM_PROMPT = [
  '## Context equivalence (`focus_equate`)',
  '',
  'A fold replaces earlier conversation with a shorter equivalent that preserves its effect on understanding, responses, and actions across topics.',
  '',
  'Fold when substantial history can be represented more concisely or a context or image pressure reminder arrives. At critical pressure, fold before continuing other work.',
  '',
  'Preserve exact source wording when it matters later. Use `focus_read` to retrieve an original message by its source seq.',
  '',
  'Conclusions and verified results remain valid within their original scope unless new evidence changes them.',
].join('\n');
