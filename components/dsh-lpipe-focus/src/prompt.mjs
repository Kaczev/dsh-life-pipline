export const FOCUS_PROMPT_SECTION_NAME = 'dsh-lpipe-focus';
export const FOCUS_PROMPT_ORDER = 712;

export const FOCUS_SYSTEM_PROMPT = [
  '## Context equivalence (`focus_equate`)',
  '',
  'A fold shortens history while preserving continuity across topics. Verified results stand within their original scope unless new evidence changes them.',
  '',
  'Fold when substantial history no longer needs to stay verbatim or a context or image pressure reminder arrives. At critical pressure, fold before continuing other work.',
].join('\n');
