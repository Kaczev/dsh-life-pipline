// Atomic call views. DSH owns call pairing, the enclosing turn and its disclosure reset.
function createFocusToolView(locale) {
  const t = (zh, en) => locale.resolveText?.({ zh, en }) ?? (locale.getLocale().active === 'zh' ? zh : en);
  const subscribe = notify => locale.subscribe(notify);
  const snapshot = () => locale.getSnapshot();

  /* Lucide: bookmark-plus, layers, images, book-open, search, history, chevron-right.
   * https://github.com/lucide-icons/lucide/blob/main/LICENSE
   * ISC License
   * Copyright (c) 2026 Lucide Icons and Contributors
   *
   * Permission to use, copy, modify, and/or distribute this software for any
   * purpose with or without fee is hereby granted, provided that the above
   * copyright notice and this permission notice appear in all copies.
   *
   * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
   * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
   * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
   * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
   * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
   * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
   * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
   *
   * Feather-derived icons (search, chevron-right): The MIT License (MIT)
   * Copyright (c) 2013-present Cole Bemis
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE.
   */
  const paths = {
    prepare: 'M12 7v6m3-3H9m8-7a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z',
    fold: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12 M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17',
    images: 'm22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16 M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2',
    memory: 'M12 7v14m-9-3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4a4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3a3 3 0 0 0-3-3z',
    query: 'm21 21-4.34-4.34',
    seq: 'M3 12a9 9 0 1 0 9-9a9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5m4-1v5l4 2',
    arrow: 'm9 18 6-6-6-6',
  };
  function glyph(kind) {
    return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', strokeWidth: 2, stroke: 'currentColor',
      fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: paths[kind] ?? paths.memory }),
    kind === 'query' && h('circle', { cx: 11, cy: 11, r: 8 }),
    kind === 'images' && h('circle', { cx: 13, cy: 7, r: 1, fill: 'currentColor' }),
    kind === 'images' && h('rect', { width: 14, height: 14, x: 8, y: 2, rx: 2 }));
  }

  function modeLabel(mode, picture = false) {
    if (mode === 'retired') return picture ? t('解除关联', 'Unlink') : t('退出记忆', 'Retire');
    if (mode === 'keep') return picture ? t('展示', 'Show') : t('直接保留', 'In view');
    return t('按需回忆', 'On recall');
  }

  function Memory({ row }) {
    return h('li', { className: 'lpf-entry' },
      h('div', { className: 'lpf-line' },
        h('bdi', { className: 'lpf-name' }, row.name),
        row.mode && h('span', { className: 'lpf-mode', 'data-mode': row.mode }, modeLabel(row.mode))),
      row.body && h('div', { className: 'lpf-text', dir: 'auto' }, row.body),
      row.references && h('div', { className: 'lpf-links' }, t('引用', 'References'), ' ', row.references),
      row.pictures.map(({ mode, purpose, ref }, i) => h('div', { className: 'lpf-line lpf-picture', key: i },
        glyph('images'), h('bdi', null, purpose), h('span', { className: 'lpf-mode', 'data-mode': mode }, modeLabel(mode, true)),
        ref && h('code', null, ref))));
  }

  function ChangeList({ model }) {
    const { rows, selection, note } = model;
    return h(React.Fragment, null,
      rows.length > 0 && h('ul', { className: 'lpf-list' }, rows.map(row => h(Memory, { key: row.name, row }))),
      selection && h('div', { className: 'lpf-entry' }, selection.length
        ? h(React.Fragment, null, h('span', { className: 'lpf-name' }, t('展示这些图片', 'Show these images')),
          h('div', { className: 'lpf-links' }, selection.join(' · '))) : t('收起全部图片，保留原附件。', 'Hide all images without removing attachments.')),
      !rows.length && !selection && !note && h('div', { className: 'lpf-entry' }, t('使用已登记的预备内容进行等效。', 'Fold using the registered changes.')),
      note && h('div', { className: 'lpf-note' }, note));
  }

  function Recall({ model }) {
    const { names, summary, action, images, output, state } = model;
    const target = names?.join(t('、', ', ')) ?? summary;
    const rows = state === 'ok' ? recallRows(action, output, t) : [];
    const showTarget = target && !(names?.length === 1 && rows[0]?.name === target)
      && !(action === 'seq' && rows[0]?.seq === target);
    const showRequest = showTarget || (images && !(images === true && model.attachments.length));
    return h(React.Fragment, null,
      showRequest && h('div', { className: 'lpf-request' },
        showTarget && h('bdi', { className: 'lpf-name' }, target),
        images && h('span', null, images === true ? t('请求查看图片', 'Images requested') : t('请求查看：', 'Requested images: ') + images.join(' · '))),
      rows.map((row, i) => h('div', { className: 'lpf-passage', key: i },
        row.source && h('div', { className: 'lpf-line lpf-picture' }, glyph('images'),
          t(`原图 ${row.source} · 附图 #${row.index}`, `Source ${row.source} · Image #${row.index}`)),
        row.name && h('div', { className: 'lpf-line' },
          h('bdi', { className: 'lpf-name' }, row.name),
          row.seq && h('span', { className: 'lpf-links' }, row.seq),
          row.mode && h('span', { className: 'lpf-mode', 'data-mode': row.mode }, modeLabel(row.mode)),
          row.prepared && h('span', null, t('已预备', 'Registered')),
          row.images > 0 && h('span', null, imageCount(row.images, t))),
        row.text && h('div', { className: 'lpf-text', dir: 'auto' }, row.text))));
  }

  // Mount only inside the expanded call. Never resolve user-typed image IDs or
  // construct private URLs. The authenticated loader owns its returned URL.
  function Picture({ attachment, loadImage, index }) {
    const [result, setResult] = React.useState(null);
    const [large, setLarge] = React.useState(false);
    React.useEffect(() => {
      let live = true;
      const finish = src => { if (live) setResult({ attachment, loadImage, src: typeof src === 'string' ? src : '' }); };
      Promise.resolve().then(() => loadImage(attachment)).then(finish, () => finish(''));
      return () => { live = false; };
    }, [attachment, loadImage]);
    const ready = result?.attachment === attachment && result.loadImage === loadImage;
    const alt = typeof attachment.name === 'string' && attachment.name || t(`回忆图片 ${index + 1}`, `Recalled image ${index + 1}`);
    if (!ready || !result.src) return h('span', { className: 'lpf-unavailable' },
      alt, ' · ', ready ? t('图片不可用', 'Unavailable') : t('载入中', 'Loading'));
    return h('button', { type: 'button', className: 'lpf-photo', 'aria-pressed': large,
      'aria-label': `${large ? t('缩小', 'Shrink') : t('放大', 'Enlarge')} · ${alt}`, onClick: () => setLarge(!large) },
    h('img', { alt, src: result.src, decoding: 'async', onError: () => setResult({ attachment, loadImage, src: '' }) }),
    h('span', { 'aria-hidden': true }, `#${index + 1}`));
  }

  function RawRecord({ model, toolName }) {
    const rawOnly = model.action === 'raw';
    const [open, setOpen] = React.useState(rawOnly);
    return h('details', { className: 'lpf-record', open, onToggle: e => setOpen(e.currentTarget.open) },
      h('summary', null, t('原始记录', 'Raw record'), ' · ', toolName),
      open && h('div', null,
        h('div', { className: 'lpf-code-label' }, t('输入', 'Input')),
        h('pre', { tabIndex: 0 }, model.raw || t('无可用参数', 'Arguments unavailable')),
        model.output && h(React.Fragment, null, h('div', { className: 'lpf-code-label' }, t('输出', 'Output')), h('pre', { tabIndex: 0 }, model.output)),
        model.attachments.map((ref, i) => h('pre', { key: i, tabIndex: 0 }, JSON.stringify(ref, null, 2)))));
  }

  return function FocusToolView({ phase, toolName, block, useDisclosure, inspect, loadImage }) {
    const { expanded, toggle } = useDisclosure();
    const bodyId = React.useId();
    const language = React.useSyncExternalStore(subscribe, snapshot);
    const preparing = phase === 'preparing';
    const model = React.useMemo(() => preparing ? null : focusCallModel({ phase, toolName, block }, t),
      [phase, toolName, block, language]) ?? focusCallModel({ phase, toolName, block }, t);
    const { title, action, caption, state, status, count, total } = model;
    const more = total > 0 && (total > 1 || !count) ? t(`共 ${total} 项`, `${total} total`)
      : count > 1 ? t(`等 ${count} 项`, `+${count - 1}`) : '';
    const opened = !preparing && expanded;
    return h('section', { className: 'lpf-call', 'data-state': state },
      h('style', null, FOCUS_TOOL_CSS),
      h(preparing ? 'div' : 'button', { className: 'lpf-head', ...(!preparing && {
        type: 'button', onClick: toggle, 'aria-expanded': opened, 'aria-controls': bodyId,
      }) },
      glyph(action), h('span', { className: 'lpf-title' }, title),
      caption && h('span', { className: 'lpf-topic' },
        h('bdi', { className: 'lpf-caption', title: caption }, caption),
        more && h('span', { className: 'lpf-count' }, more)),
      status && h('span', { className: 'lpf-status' }, status),
      !preparing && h('span', { className: 'lpf-chevron' }, glyph('arrow'))),
      h('span', { className: 'lpf-live', role: 'status' }, `${title} · ${status || t('工具已返回', 'Tool returned')}`),
      !preparing && h('div', { id: bodyId, className: 'lpf-body', hidden: !opened }, opened && h(React.Fragment, null,
        model.problem && h('div', { className: 'lpf-problem', tabIndex: 0 }, model.problem),
        action !== 'raw' && h('div', { className: 'lpf-content', tabIndex: 0, role: 'group', 'aria-label': title },
          toolName === 'focus_read' ? h(Recall, { model }) : h(ChangeList, { model })),
        model.attachments.length > 0 && h('div', { className: 'lpf-gallery' }, model.attachments.map((attachment, index) =>
          h(Picture, { key: `${attachment.attachmentId}:${index}`, attachment, index, loadImage }))),
        h('div', { className: 'lpf-bottom' }, h(RawRecord, { model, toolName }),
          inspect && h('button', { type: 'button', className: 'lpf-inspect', onClick: () => inspect() }, t('查看轨迹', 'Inspect'))))));
  };
}
