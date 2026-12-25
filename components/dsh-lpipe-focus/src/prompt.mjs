export const FOCUS_PROMPT_SECTION_NAME = 'dsh-lpipe-focus';
export const FOCUS_PROMPT_ORDER = 712;

export const FOCUS_SYSTEM_PROMPT = [
  '## Context equivalence (`focus_equate`)',
  '',
  'A fold replaces history with a shorter equivalent, preserving its effect on understanding, responses, and actions across threads.',
  '',
  'Conclusions and verified results remain valid within their original scope unless new evidence changes them.',
  '',
  'Fold when substantial history can be represented more concisely or a context or image pressure reminder arrives. At critical pressure, fold before other work.',
].join('\n');
