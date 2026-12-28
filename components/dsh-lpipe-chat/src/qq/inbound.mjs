import { registerFile } from '../files.mjs';

const MAX_QUOTED_MEDIA = 4;
const QQ_IMAGE_HOST = /(?:^|\.)(?:myqcloud\.com|qpic\.cn|qq\.com(?:\.cn)?|tencentcos\.com|ugcimg\.cn)$/i;
const QQ_FILE_HOST = /(?:^|\.)qq\.com(?:\.cn)?$/i;
const clean = value => typeof value === 'string' ? value.trim() : '';
const itemsOf = source => Array.isArray(source?.attachments)
  ? source.attachments.filter(item => item && typeof item === 'object') : [];
const typeOf = item => clean(item.content_type ?? item.contentType).split(';')[0].trim().toLowerCase();
const isAudio = type => type === 'voice' || type.startsWith('audio/');
const isImage = item => typeOf(item).startsWith('image/') || /\.(?:gif|jpe?g|png|webp)$/i.test(clean(item.filename));

function transcript(item) {
  return isAudio(typeOf(item)) ? clean(item.asr_refer_text) : '';
}

function body(source, items) {
  const text = clean(source?.content);
  const voice = items.map(transcript).filter(Boolean);
  return [...voice.map(line => `[voice] ${line}`), ...(text && !voice.includes(text) ? [text] : [])].join('\n');
}

function imageOf(item, url) {
  return { remote: { channel: 'qq', url }, mediaType: typeOf(item), name: clean(item.filename) };
}

function quotedUrl(item, image) {
  const raw = clean(item.url);
  try {
    const url = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    return (image ? QQ_IMAGE_HOST : QQ_FILE_HOST).test(url.hostname) ? url.href : null;
  } catch { return null; }
}

// Only the SDK's structured reply carries media. Do not infer references from
// user text, dereference competing message IDs, or fetch files without consent.
export function qqInbound(message) {
  const items = itemsOf(message);
  const images = items.filter(isImage).map(item => imageOf(item, clean(item.url).replace(/^\/\//, 'https://')));
  const fileItems = items.filter(item => !isImage(item) && (clean(item.url) || !transcript(item)));
  const current = { text: body(message, items), images, fileItems };
  if (!clean(message.refMsgIdx) || (!current.text && !items.length)) return current;

  const element = Array.isArray(message.msgElements) ? message.msgElements[0] : null;
  const quoted = itemsOf(element);
  const quote = { text: body(element, quoted), files: [], imageStart: images.length, unavailable: [] };
  for (const item of quoted) {
    const type = typeOf(item);
    if (transcript(item)) continue;
    const image = isImage(item);
    const url = quotedUrl(item, image);
    const name = clean(item.filename).replace(/[\r\n]/g, ' ') || (image ? 'image' : 'file');
    if (!url || isAudio(type) || type.startsWith('video/') || images.length - quote.imageStart + quote.files.length >= MAX_QUOTED_MEDIA) {
      quote.unavailable.push(name);
    } else if (image) {
      images.push(imageOf({ ...item, filename: name }, url));
    } else {
      quote.files.push(registerFile('qq', { filename: name, url, size: item.size }));
    }
  }
  return { ...current, quote };
}
