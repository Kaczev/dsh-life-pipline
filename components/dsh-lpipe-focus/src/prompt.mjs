export const FOCUS_PROMPT_SECTION_NAME = 'dsh-lpipe-focus';
export const FOCUS_PROMPT_ORDER = 712;

export const FOCUS_SYSTEM_PROMPT = [
  '## Context equivalence (`focus_equate`)',
  '',
  'Context equivalence preserves what matters when earlier conversation is replaced by a shorter account.',
  '',
  'Fold when substantial context is no longer needed verbatim or context space is running low.',
  '',
  'Preserved conclusions and results remain valid within their original scope unless new evidence changes them.',
].join('\n');
