import { randomUUID } from 'node:crypto';
import { BiliError, biliErrorResult, integer, isBvid, videoId } from './api.mjs';

const SOURCE_PAGE_SIZE = 20;
const MAX_PAGE = 10000;
const MAX_SCAN_PAGES = 3;
const CURSOR_TTL = 30 * 60 * 1000;
const MAX_CURSORS = 128;
const MAX_SEEN = 512;
const cursors = new WeakMap();
const midPattern = /^[1-9]\d{0,19}$/;
const normalize = text => text.normalize('NFKC').toLowerCase();

function start({query, mid, video, page}) {
  if (query !== undefined && (typeof query !== 'string' || !query.trim() || query.length > 200)) {
    throw new BiliError('query 需要 1–200 个字符。', {code:'INVALID_ARGUMENT'});
  }
  if (mid !== undefined && !midPattern.test(String(mid))) {
    throw new BiliError('mid 必须是有效的 UP 主数字 ID。', {code:'INVALID_ARGUMENT'});
  }
  const bvid = video === undefined ? undefined : videoId(video);
  const mode = bvid ? 'related' : mid !== undefined ? 'uploader' : query !== undefined ? 'search' : 'feed';
  return {
    mode, bvid, mid:mid === undefined ? mid : String(mid), query:query?.trim(),
    page:integer(page, 1, MAX_PAGE, 'page'), pendingPage:null, pending:[], seen:[], sourceTruncated:false,
  };
}

function resume(api, args) {
  if (typeof args.cursor !== 'string' || [args.query, args.mid, args.video, args.page].some(value=>value!==undefined)) {
    throw new BiliError('cursor 应单独使用，可同时指定 limit。', {code:'INVALID_CURSOR'});
  }
  const entry = cursors.get(api)?.get(args.cursor);
  if (!entry || Date.now() >= entry.expiresAt) {
    throw new BiliError('浏览续接已失效，请重新发起原查询。', {code:'INVALID_CURSOR'});
  }
  return entry.state;
}

function keepCursor(api, state) {
  let entries = cursors.get(api);
  if (!entries) cursors.set(api, entries = new Map());
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(key);
  }
  if (entries.size >= MAX_CURSORS) entries.delete(entries.keys().next().value);
  const cursor = randomUUID();
  entries.set(cursor, {state, expiresAt:now+CURSOR_TTL});
  return cursor;
}

async function sourcePage(api, {mode, bvid, mid, query}, page, signal) {
  if (mode === 'related') return api.related({video:bvid}, signal);
  if (mode === 'uploader') return api.uploader({mid,page}, signal);
  if (mode === 'search') return api.search({query,page}, signal);
  return api.feed({page,limit:SOURCE_PAGE_SIZE}, signal);
}

function cleanItems(items, {mode, bvid, mid, query}) {
  const words = query && mode !== 'search' ? normalize(query).split(/\s+/u) : [];
  return items.filter(item=>{
    if (!isBvid(item?.bvid) || item.bvid === bvid) return false;
    if (mode === 'related' && mid && String(item.mid) !== mid) return false;
    return words.every(word=>normalize(item.title ?? '').includes(word));
  });
}

export async function browse(api, args={}, signal) {
  const state = args.cursor === undefined ? start(args) : resume(api, args);
  const {mode} = state;
  const limit = integer(args.limit, state.limit ?? (mode === 'feed' ? 12 : 20), 30, 'limit');
  const items = [], pending = [...state.pending], seen = new Set(state.seen);
  let {page, pendingPage, sourceTruncated} = state;
  let scannedPages = 0, unavailable;
  const sourcePageStart = pendingPage ?? page;
  while (items.length < limit && (pending.length || page !== null)) {
    signal?.throwIfAborted();
    if (pending.length) {
      items.push(...pending.splice(0, limit-items.length));
      continue;
    }
    if (scannedPages === MAX_SCAN_PAGES) break;
    try {
      const result = await sourcePage(api, state, page, signal);
      scannedPages++;
      const matches = cleanItems(result.items, state);
      const offset = mode === 'related' ? SOURCE_PAGE_SIZE * (page-1) : 0;
      pendingPage = page;
      for (const item of matches.slice(offset)) {
        if (seen.has(item.bvid)) continue;
        pending.push(item);
        seen.add(item.bvid);
      }
      sourceTruncated ||= result.sourceTruncated === true;
      page = mode !== 'related' && Number.isInteger(result.nextPage) && result.nextPage > page && result.nextPage <= MAX_PAGE
        ? result.nextPage : null;
    } catch (error) {
      signal?.throwIfAborted();
      const expected = biliErrorResult(error);
      if (!expected || !items.length) throw error;
      unavailable = expected;
      break;
    }
  }
  const more = pending.length > 0 || page !== null;
  const nextCursor = more ? keepCursor(api, {
    ...state, page, limit, pendingPage:pending.length ? pendingPage : null,
    pending, seen:[...seen].slice(-MAX_SEEN), sourceTruncated,
  }) : null;
  return {
    source:mode === 'feed' ? 'homepage-recommendations' : mode,
    items, page:sourcePageStart, nextPage:pending.length === 0 ? page : null, nextCursor,
    ...(scannedPages === MAX_SCAN_PAGES && items.length < limit && more ? {scanLimited:true} : {}),
    ...(sourceTruncated ? {sourceTruncated:true} : {}),
    ...(unavailable ? {partial:true, unavailable} : {}),
  };
}
