import { BiliError, biliApiError, biliErrorResult, cleanText, isBiliCdn, requireVideoPart, videoId, videoPart } from './api.mjs';
import { checkShape, fetchSpriteIndex, trimIndexToGrid } from './vendor/storyboard/lib/sprite-index.js';
import { fetchDanmaku, isAd, summarizeDanmaku, formatDanmaku } from './vendor/storyboard/lib/danmaku.js';

const MB = 1024 * 1024;
const MAX_SHEETS = 16;
const MAX_BYTES = 32 * MB;
const MAX_TIMESTAMPS = 10000;
const INDEX_TIMEOUT_MS = 90000;
const FALLBACK_TIMEOUT_MS = 120000;
const apiOrigin = 'https://api.bilibili.com';
const listPath = '/x/player/pagelist';
const shotPath = '/x/player/videoshot';
const viewPath = '/x/web-interface/view';
const apiPaths = new Set([listPath, shotPath, viewPath]);
const SMALL_DANMAKU_SAMPLE = 20;
class IndexLimit extends BiliError {
  constructor() { super('缩略图索引超过单次交付上限', {code:'RESPONSE_LIMIT'}); }
}

function indexFailure(error) {
  const known = biliErrorResult(error);
  if (known) return known;
  // The vendored helper retries malformed tables and reports their final shape as an Error.
  if (/^videoshot 索引不可用：code=0\s/.test(error?.message)) {
    return {available:false, code:'INDEX_UNAVAILABLE', reason:'B 站未返回可对应到缩略图的时间表'};
  }
  return undefined;
}

function timeoutResult() {
  return new BiliError('B 站媒体请求超时，可以稍后再试。', {code:'TIMEOUT'});
}

// The vendored helpers take a fetch implementation. Keep their requests in the
// same cooldown queue as browsing, and buffer only validated public responses.
function publicMedia(api, signal) {
  let parts, partStats;
  let sheets = 0, bytes = 0, timestamps = 0;
  const fetchImpl = async (input, {signal:requestSignal, headers}={}) => {
    const combined = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
    try {
      return await request(input, combined, headers);
    } catch (error) {
      if (combined.aborted && combined.reason?.name==='TimeoutError') throw timeoutResult();
      throw error;
    }
  };
  const request = async (input, combined, headers) => {
    combined.throwIfAborted();
    let url;
    try { url = new URL(input); }
    catch { throw new BiliError('B 站缩略图地址无效', {code:'UPSTREAM_RESPONSE'}); }
    if (!isBiliCdn(url)) throw new BiliError('资源地址不在 B 站域名范围', {code:'UPSTREAM_RESPONSE'});
    const path = url.pathname;
    if (url.hostname==='api.bilibili.com') {
      if (!apiPaths.has(path)) throw new BiliError('不支持的 B 站媒体 API', {code:'UPSTREAM_RESPONSE'});
      if (path===listPath && parts) return Response.json(parts);
      const body = await api.publicResponse(url,{json:true,signal:combined,headers});
      if (path===listPath) {
        if (body?.code!==0) throw biliApiError(path,body?.code);
        if (!Array.isArray(body.data) || !body.data.length || body.data.some(p=>!Number.isSafeInteger(p?.page) || p.page<1 || !Number.isSafeInteger(p.cid) || p.cid<1)) {
          throw new BiliError('B 站未返回有效的分 P 列表', {code:'UPSTREAM_RESPONSE'});
        }
        parts = body;
      }
      if (path===viewPath && body?.code===0) partStats = body.data?.pages;
      if (path===shotPath) {
        if (body?.code!==0) throw biliApiError(path,body?.code);
        const {index, image, img_x_len, img_y_len} = body.data ?? {};
        const cells = img_x_len * img_y_len;
        const validGrid = [img_x_len, img_y_len].every(n=>Number.isSafeInteger(Number(n)) && Number(n)>0);
        if (!validGrid || Array.isArray(index) && index.some((n,i)=>!Number.isFinite(n) || n<0 || (i>0 && n<index[i-1]))) {
          // Route invalid tables through the upstream shape-check retry, too.
          return Response.json({...body, data:{...body.data, index:[]}});
        }
        if (Array.isArray(index) && Array.isArray(image)) {
          // Budget the usable cells before fetching any sheets. The helper needs the raw tail for its warning.
          const trimmed = trimIndexToGrid(index, cells*image.length);
          const shape = checkShape({index:trimmed.index, imgXLen:img_x_len, imgYLen:img_y_len, sheets:image.length});
          if (shape.ok && (timestamps+shape.actual>MAX_TIMESTAMPS || sheets+image.length>MAX_SHEETS)) throw new IndexLimit();
        }
      }
      return Response.json(body);
    }
    if (url.hostname==='comment.bilibili.com' && /^\/\d+\.xml$/.test(path)) {
      const data = await api.publicResponse(url,{signal:combined,maxBytes:4*MB,headers});
      const xml = data.toString('utf8');
      if (!/<i(?:[\s>]|\/>)/.test(xml)) throw new BiliError('B 站未返回有效的弹幕数据', {code:'UPSTREAM_RESPONSE'});
      return new Response(xml);
    }
    if (!(url.hostname==='hdslb.com' || url.hostname.endsWith('.hdslb.com'))) {
      throw new BiliError('不支持的 B 站缩略图地址', {code:'UPSTREAM_RESPONSE'});
    }
    if (sheets>=MAX_SHEETS || bytes>=MAX_BYTES) throw new IndexLimit();
    const data = await api.publicResponse(url,{signal:combined,maxBytes:8*MB,headers});
    if (bytes+data.length>MAX_BYTES) throw new IndexLimit();
    sheets++;
    bytes += data.length;
    return new Response(data);
  };
  return {
    fetchImpl,
    count:part=>{timestamps += part.index.length;},
    partStat:page=>Array.isArray(partStats) ? partStats.find(p=>p.page===page)?.danmaku ?? null : null,
  };
}

function imageInput(data, name) {
  if (data[0]===0xff && data[1]===0xd8 && data[2]===0xff) return {data, mediaType:'image/jpeg', name:`${name}.jpg`};
  if (data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return {data, mediaType:'image/png', name:`${name}.png`};
  throw new BiliError('B 站缩略图图像格式无效', {code:'UPSTREAM_RESPONSE'});
}

function describePart(part, bvid, items) {
  const {cols, rows, cellWidth, cellHeight} = part.sheets[0];
  const firstImage = items.length + 1;
  items.push(...part.sheets.map((sheet, i)=>imageInput(sheet.data, `bili-index-${bvid}-p${part.part.page}-${i+1}`)));
  return {
    part:part.part.page, source:'site-index', title:cleanText(part.part.part), duration:part.part.duration,
    firstImage, sheetCount:part.sheets.length, cols, rows, cellWidth, cellHeight,
    timestamps:part.index, gap:part.gap,
    coverage:{from:part.index[0], to:part.index.at(-1), thumbnails:part.index.length},
    warnings:part.warnings.map(w=>w.replaceAll('video_storyboard','bili_video 选择 storyboard')),
  };
}

export function createSiteMedia({api, saveImages, watch}) {
  return {
    async index({video, part}, executionSignal) {
      const bvid = videoId(video);
      const requested = part==='all' ? part : videoPart(video, part);
      const timeout = AbortSignal.timeout(INDEX_TIMEOUT_MS);
      const signal = executionSignal ? AbortSignal.any([timeout,executionSignal]) : timeout;
      const media = publicMedia(api, signal);
      const endpoint = `${apiOrigin}${listPath}?bvid=${bvid}`;
      const {data:all} = await (await media.fetchImpl(endpoint)).json();
      const url = String(video).trim()===bvid ? null : new URL(String(video).trim());
      const start = url?.hash==='#bili-index-next' ? Number(url.searchParams.get('p')) || 1 : 1;
      const info = {parts:all, totalParts:all.length};
      const pages = requested==='all' ? all.map(p=>p.page).filter(page=>page>=start).sort((a,b)=>a-b) : [requested];
      if (requested!=='all' || !pages.length) requireVideoPart(info,requested==='all' ? start : requested);
      const items = [], parts = [], failures = [];
      let nextPart = null;
      let fallbackCandidate;
      for (const page of pages) {
        try {
          const result = await fetchSpriteIndex({input:bvid,page,fetchImpl:media.fetchImpl});
          const [indexed] = result.parts;
          const described = describePart(indexed,bvid,items);
          media.count(indexed);
          parts.push(described);
        } catch (error) {
          executionSignal?.throwIfAborted();
          const failure = timeout.aborted ? {available:false, code:'TIMEOUT', reason:'B 站缩略图索引请求超时'} : indexFailure(error);
          if (!failure) throw error;
          const entry = {part:page,...failure};
          failures.push(entry);
          if (requested==='all' && (timeout.aborted || failure.code==='RATE_LIMITED' || error instanceof IndexLimit && parts.length>0)) {
            nextPart = page;
            break;
          }
          if (failure.code==='INDEX_UNAVAILABLE') fallbackCandidate ??= entry;
        }
      }
      executionSignal?.throwIfAborted();
      const storyboards = [];
      let frames = [];
      // Use leftover attachment slots for one bounded fallback, after prioritizing valid indexes.
      if (watch && fallbackCandidate && !timeout.aborted && !failures.some(f=>f.code==='RATE_LIMITED')) {
        if (items.length<MAX_SHEETS) {
          const deadline = AbortSignal.timeout(FALLBACK_TIMEOUT_MS);
          const fallbackSignal = executionSignal ? AbortSignal.any([deadline,executionSignal]) : deadline;
          try {
            const {images, ...board} = await watch(
              {video:bvid,part:fallbackCandidate.part,from:0,to:180}, fallbackSignal, {maxSheets:MAX_SHEETS-items.length},
            );
            fallbackSignal.throwIfAborted();
            if (board.available===false) fallbackCandidate.fallback = board;
            else if (images?.length && items.length+images.length<=MAX_SHEETS) {
              frames = images;
              storyboards.push({...board, source:'storyboard', firstImage:items.length+1, sheetCount:frames.length});
            } else fallbackCandidate.fallback = {available:false, code:'STORYBOARD_UNAVAILABLE', reason:'未能交付分镜图像'};
          } catch (error) {
            executionSignal?.throwIfAborted();
            const failure = biliErrorResult(deadline.aborted ? timeoutResult() : error);
            if (!failure) throw error;
            fallbackCandidate.fallback = failure;
          }
        } else fallbackCandidate.fallback = {available:false, code:'RESPONSE_LIMIT', reason:'本次图像上限已满，可单独请求该分 P 的分镜'};
      }
      executionSignal?.throwIfAborted();
      const saved = items.length ? await saveImages(items) : [];
      const images = [...saved,...frames];
      const available = Boolean(parts.length || storyboards.length);
      const issue = failures[0];
      return {
        bvid, requested, totalParts:all.length, available, parts, storyboards, images, nextPart,
        ...(failures.length ? {failures} : {}),
        ...(!available && issue ? {code:issue.code, reason:issue.reason, ...(issue.retryAfterSeconds!==undefined ? {retryAfterSeconds:issue.retryAfterSeconds} : {})} : {}),
        ...(nextPart!==null ? {nextVideo:`https://www.bilibili.com/video/${bvid}?p=${nextPart}#bili-index-next`} : {}),
        ...(parts.length ? {note:'时间表从每个分 P 的首张附件开始逐格按行对应，保留重复秒数。缩略图用于定位。'} : {}),
      };
    },
    async danmaku({video, part}, executionSignal) {
      const bvid = videoId(video);
      const page = videoPart(video, part);
      const signal = AbortSignal.any([AbortSignal.timeout(60000), ...(executionSignal?[executionSignal]:[])]);
      const media = publicMedia(api, signal);
      const {data:parts} = await (await media.fetchImpl(`${apiOrigin}${listPath}?bvid=${bvid}`)).json();
      requireVideoPart({parts, totalParts:parts.length},page);
      const data = await fetchDanmaku({input:bvid,page,fetchImpl:media.fetchImpl});
      executionSignal?.throwIfAborted();
      const count = data.totalParts>1 ? media.partStat(page) : data.stats?.danmaku;
      const total = Number.isSafeInteger(count) && count>=0 ? count : null;
      const rows = data.rows.filter(row=>row.t>=0);
      const facts = {bvid, part:page, totalParts:data.totalParts, siteCount:total, fetched:rows.length};
      if (total===null) facts.note = '站点未提供本分 P 的弹幕总数，无法判断接口覆盖比例。';
      if (!rows.length) return {...facts,available:false,code:'NO_DANMAKU',reason:'B 站本次未返回弹幕'};
      const retained = rows.filter(row=>!isAd(row.text));
      if (retained.length<=SMALL_DANMAKU_SAMPLE) {
        const messages = retained.sort((a,b)=>a.t-b.t)
          .map(({t,text})=>({time:t,text:text.slice(0,500).replace(/\s+/g,' ')}));
        return {...facts, available:true, messages, filtered:rows.length-retained.length,
          ...(total>0 && rows.length/total<0.98 ? {sampled:true} : {})};
      }
      const summary = summarizeDanmaku(rows);
      for (const group of [...summary.shortGroups,...summary.longTail]) group.text = group.text.slice(0,500).replace(/\s+/g,' ');
      const text = formatDanmaku(summary, {stats:{danmaku:total}})
        .replace(/。要看更多就调[^。]*。/g,'。')
        .replace('要画面用 `video_storyboard` / `video_index`，要台词用 `video_locate`。','可用 bili_video 的 storyboard、index 查看画面，用 subtitles 查看站点字幕。');
      return {bvid, part:page, totalParts:data.totalParts, siteCount:total, fetched:summary.rawTotal, text,
        ...(total===null ? {note:'站点未提供本分 P 的弹幕总数，无法判断接口覆盖比例。'} : {})};
    },
  };
}
