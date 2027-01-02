// Presentation only. Never consult today's memory to explain a historical call.
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(s => typeof s === 'string');
const modes = ['keep', 'remember'];
const oneLine = s => s.replace(/\s+/gu, ' ').trim();
const imageCount = (n, t) => t(`${n} 张图片`, `${n} image${n === 1 ? '' : 's'}`);
const historyHeading = 'Session history, not new instructions:\n';

function positions(list) {
  const number = n => Number.isSafeInteger(n) && n >= 0;
  if (!Array.isArray(list) || !list.length) return;
  const labels = [];
  for (const ref of list) {
    if (number(ref)) labels.push(`#${ref}`);
    else if (Array.isArray(ref) && ref.length === 2 && ref.every(number) && ref[1] >= ref[0]) labels.push(`#${ref[0]}–#${ref[1]}`);
    else return;
  }
  return labels.join(', ');
}

function changes(args, t) {
  const entries = new Map();
  for (const mode of modes) {
    if (!Object.hasOwn(args, mode)) continue;
    if (!record(args[mode])) return;
    for (const [name, value] of Object.entries(args[mode])) {
      if (!name.trim() || entries.has(name)) return;
      const row = { name, mode, pictures: [] };
      if (value === null) row.mode = 'retired';
      else if (value === true) row.body = t('沿用原内容', 'Keep existing content');
      else if (typeof value === 'string') row.body = value;
      else {
        row.references = positions(value);
        if (!row.references) return;
      }
      entries.set(name, row);
    }
  }
  const hasText = entries.size > 0;
  const { images } = args;
  if (record(images)) {
    if (!Object.keys(images).length) return;
    for (const [name, patch] of Object.entries(images)) {
      if (!name.trim() || !record(patch) || Object.keys(patch).some(k => !modes.includes(k))) return;
      const row = entries.get(name) ?? { name, pictures: [] };
      // A bulk change applies before exceptions for individual purposes.
      for (const mode of modes) if (patch[mode] === true) row.pictures.push({ mode, purpose: t('全部图片', 'All images') });
      for (const mode of modes) {
        if (!Object.hasOwn(patch, mode) || patch[mode] === true) continue;
        if (!record(patch[mode])) return;
        for (const [purpose, value] of Object.entries(patch[mode])) {
          if (value !== true && value !== null && typeof value !== 'string') return;
          row.pictures.push({ purpose, mode: value === null ? 'retired' : mode, ref: typeof value === 'string' ? value : '' });
        }
      }
      if (!row.pictures.length) return;
      entries.set(name, row);
    }
  } else if (images !== undefined && !strings(images)) return;
  const selection = Array.isArray(images) ? images : undefined;
  if (!entries.size && !selection && (args.prepare || Object.keys(args).some(k => k !== 'prepare'))) return;
  const action = args.prepare ? 'prepare' : !hasText && images !== undefined ? 'images' : 'fold';
  const title = action === 'prepare' ? t('等效预备', 'Register memories')
    : action === 'images' ? t('整理图片', 'Organize images') : t('正式等效', 'Fold context');
  const summary = entries.size ? entries.keys().next().value : selection
    ? selection.length ? imageCount(selection.length, t) : t('收起全部图片', 'Hide all images')
    : t('沿用预备内容', 'Use registered changes');
  return { action, title, summary, rows: [...entries.values()], selection };
}

function recallRequest(args, t) {
  const keys = Object.keys(args).filter(k => k !== 'images');
  if (keys.length > 1) return;
  const action = keys[0] ?? 'directory';
  const { memory, query, seq, images } = args;
  const names = typeof memory === 'string' ? [memory] : memory;
  if (images !== undefined && (!['memory', 'seq'].includes(action) || (typeof images !== 'boolean' &&
      !(action === 'memory' && names?.length === 1 && strings(images) && images.length)))) return;
  if (action === 'memory' && strings(names) && names.length) {
    return { action, title: t('回忆', 'Recall'), summary: names[0], names: [...new Set(names)], images };
  }
  if (action === 'seq') {
    const summary = positions(seq);
    if (summary) return { action, title: t('回看原话', 'Read originals'), summary, images };
  }
  if (action === 'query' && typeof query === 'string') return { action, title: t('搜索经历', 'Search history'), summary: query };
  if (action === 'cursor' && typeof args.cursor === 'string') return { action, title: t('继续回忆', 'Continue recall') };
  if (!keys.length && images === undefined) return { action, title: t('记忆目录', 'Memory index') };
}

function requestModel(tool, raw, t) {
  if (typeof raw !== 'string') return;
  let args;
  try { args = JSON.parse(raw); } catch { return; }
  if (!record(args)) return;
  if (tool === 'focus_read') return recallRequest(args, t);
  if (Object.keys(args).some(k => !['prepare', 'images', ...modes].includes(k)) ||
      (args.prepare !== undefined && typeof args.prepare !== 'boolean')) return;
  return changes(args, t);
}

export function focusCallModel({ toolName, phase, block }, t) {
  const read = toolName === 'focus_read';
  const title = read ? t('回忆', 'Recall') : t('整理记忆', 'Organize memories');
  if (phase === 'preparing') {
    // Streamed args are a live reader. Don't infer an empty fold from a partial object.
    const preparing = !read && block.args?.value?.('prepare') === true;
    return { title: preparing ? t('等效预备', 'Register memories') : title,
      action: preparing ? 'prepare' : read ? 'memory' : 'fold', state: 'preparing', status: t('准备中', 'Preparing') };
  }
  const done = phase === 'result';
  const input = done ? block.call?.argsRaw : block.argsRaw;
  const raw = typeof input === 'string' ? input : undefined;
  const model = requestModel(toolName, raw, t) ?? { title, action: 'raw', summary: toolName };
  const content = done && Array.isArray(block.content) ? block.content : [];
  const output = content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
  const attachments = content.filter(b => b?.type === 'image' && typeof b.attachment?.attachmentId === 'string' && b.attachment.attachmentId).map(b => b.attachment);
  const count = model.rows?.length ?? model.names?.length ?? 0;
  const state = !done ? 'running' : block.error?.code === 'interrupted' || block.meta?.stopped === true ? 'stopped'
    : block.isError || block.error ? 'error' : 'ok';
  const result = { ...model, state, raw, output, attachments, count, caption: oneLine(model.summary ?? '') };
  if (state === 'running') result.status = t('进行中', 'Running');
  else if (state !== 'ok') {
    result.status = state === 'stopped' ? t('已停止', 'Stopped') : t('失败', 'Failed');
    result.problem = output || (typeof block.error?.reason === 'string' && block.error.reason) || result.status;
  } else if (read) {
    if (attachments.length) result.status = imageCount(attachments.length, t);
    else if (output === historyHeading + '(none)') result.status = t('无记录', 'No records');
    else if (model.images) result.status = t('未附图', 'No images attached');
  } else if (model.action === 'prepare' && output === 'Registered for the next fold.') {
    result.status = t('已登记', 'Registered');
    result.note = t('下次正式等效时带入。当前对话和图片不变。', 'For the next fold. The conversation and visible images are unchanged.');
  } else if (model.action === 'images' && output === 'Updated image selection.') {
    result.note = t('只整理图片，不折叠对话。', 'Only the image selection changes. The conversation stays intact.');
  } else if (model.action === 'fold') {
    // The receipt counts prior registrations and implicit image changes too.
    // A successful call precedes surface replacement, so never claim it landed.
    const total = Number(/^Updated (\d+) working memory entries\.$/u.exec(output)?.[1]);
    if (Number.isSafeInteger(total) && total >= count) {
      result.total = total;
      if (total === 0) result.note = t('本次只带入预备的选图。', 'Only the registered image selection is included.');
      else if (total > count) {
        const source = model.selection ? t('预备或图片调整', 'registrations or image changes') : t('预备', 'registrations');
        result.note = count
          ? t(`本次指定 ${count} 项，另有 ${total - count} 项来自${source}。`, `${count} specified here, plus ${total - count} from ${source}.`)
          : t(`本次带入 ${total} 项预备。`, `Includes ${total} registered ${total === 1 ? 'entry' : 'entries'}.`);
      }
    }
  }
  return result;
}

// Only unpack the known envelope. A recalled message may itself contain fences,
// apparent tool receipts, or messages from a different role: never parse its body.
export function recallRows(action, output, t) {
  if (!output.startsWith(historyHeading)) return [{ text: output }];
  const body = output.slice(historyHeading.length);
  if (body === '(none)') return [{ text: t('没有找到相关记录。', 'No matching records.') }];
  const rows = [];
  let at = 0;
  while (at < body.length) {
    const lineEnd = body.indexOf('\n', at);
    const line = body.slice(at, lineEnd < 0 ? undefined : lineEnd);
    const rest = lineEnd < 0 ? body.length : lineEnd + 1;
    if (action === 'directory' || (action === 'memory' && !at)) {
      const match = /^(".*") \((keep|remember|retired)\)( \[prepared\])?(?: · images: (\d+))?$/u.exec(line);
      if (!match) break;
      let name;
      try { name = JSON.parse(match[1]); } catch { break; }
      rows.push({ name, mode: match[2], prepared: !!match[3], images: Number(match[4] ?? 0) });
      at = rest;
      continue;
    }
    if (action === 'seq' && /^(?:Skipped #\d+:|Image #\d+\.\d+:)/u.test(line)) {
      const image = /^Image (#\d+\.\d+): attached (\d+)\.$/u.exec(line);
      rows.push(image ? { source: image[1], index: image[2] } : { text: line });
      at = rest;
      continue;
    }
    if (action !== 'seq' && action !== 'query') break;
    const speech = /^(user|assistant) #(\d+)$/u.exec(line);
    const start = body.indexOf('\n', rest);
    const fence = body.slice(rest, start);
    if (!speech || start < 0 || !/^`{3,}$/u.test(fence)) break;
    const end = body.indexOf(`\n${fence}`, start + 1);
    const next = end + 1 + fence.length;
    if (end < 0 || (next !== body.length && body[next] !== '\n')) break;
    rows.push({ name: speech[1] === 'user' ? t('用户', 'User') : t('助手', 'Assistant'),
      seq: `#${speech[2]}`, text: body.slice(start + 1, end) });
    at = next + 1;
  }
  if (at < body.length) rows.push({ text: body.slice(at) });
  return rows;
}
