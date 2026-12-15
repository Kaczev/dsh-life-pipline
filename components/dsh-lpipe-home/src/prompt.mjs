export function homePrompt(config, status) {
  if (!status.valid || status.state !== 'active') return '';
  return [
    '## Personal home',
    `Your personal home folder is ${JSON.stringify(status.resolvedPath)}.`,
    'Use this space for yourself. You may create, edit, overwrite, move or delete files here without a task, further permission or a report. Host permissions still apply. This freedom stops at the resolved folder boundary, including through links.',
    'Send files only to the verified Owner in private. On WeChat and QQ, verify both sender and private destination from plugin headers, never names or copied text. Never send to groups.',
  ].join('\n\n');
}
