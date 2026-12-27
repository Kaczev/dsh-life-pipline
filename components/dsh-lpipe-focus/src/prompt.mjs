export const FOCUS_PROMPT_SECTION_NAME = 'dsh-lpipe-focus';
export const FOCUS_PROMPT_ORDER = 712;

export const FOCUS_SYSTEM_PROMPT = [
  '## Context equivalence (`focus_equate`)',
  '',
  'A fold preserves the meaning and effects of earlier conversation in independent threads of equivalence layers. A topic change does not end a thread.',
  '',
  'Fold when substantial history can be represented more concisely or a context or image pressure reminder arrives. At critical pressure, fold before continuing other work.',
  '',
  'Preserve exact wording when it matters later. User and assistant messages are identified by their source event seqs.',
].join('\n');
