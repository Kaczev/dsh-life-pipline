import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { siteSubtitlesBelong } from './vendor/storyboard/lib/transcript-pass.js';

const API_ORIGIN = 'https://api.bilibili.com';
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const RISK_CODES = new Set([-412, -352, -799, -509, -10403]);
const BV_ID = /^BV[0-9A-Za-z]{10}$/;

export class BiliError extends Error {
  constructor(message, {code, ...details}) {
    super(message);
    this.name = 'BiliError';
    this.code = code;
    this.details = details;
  }
}

export function biliErrorResult(error) {
  if (!(error instanceof BiliError)) return undefined;
  return {...error.details, available:false, code:error.code, reason:error.message};
}

function requestError(path, {apiCode, httpStatus}) {
  const details = Number.isInteger(apiCode) ? {apiCode} : httpStatus ? {httpStatus} : {};
  if (apiCode === -101 || httpStatus === 401) {
    return new BiliError('B 站要求登录，请检查账号状态。', {code:'LOGIN_REQUIRED', ...details});
  }
  const videoPaths = ['/x/web-interface/view', '/x/web-interface/archive/related', '/x/player/pagelist'];
  if ((apiCode === -404 || httpStatus === 404) && videoPaths.includes(path)) {
    return new BiliError('找不到这个视频，可能已下架或 BV 号不存在。', {code:'VIDEO_NOT_FOUND', ...details});
  }
  if ([-403, 62002, 62004, 62012].includes(apiCode) || httpStatus === 403) {
    return new BiliError('B 站当前不允许访问此内容。', {code:'NOT_AVAILABLE', ...details});
  }
  return new BiliError('B 站未能完成这个请求。', {code:'UPSTREAM_ERROR', ...details});
}

export const biliApiError = (path, apiCode) => requestError(path, {apiCode});

function networkError(error, callerSignal, timeout) {
  callerSignal?.throwIfAborted();
  if (error instanceof BiliError) return error;
  if (timeout.aborted || error?.name === 'TimeoutError') {
    return new BiliError('B 站请求超时，可以稍后再试。', {code:'TIMEOUT'});
  }
  // Fetch and its response stream report failed I/O as TypeError.
  if (error instanceof TypeError || error?.name === 'NetworkError') {
    return new BiliError('无法连接 B 站或读完响应，可以稍后再试。', {code:'NETWORK_ERROR'});
  }
  return error;
}

async function readBody(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new BiliError('B 站响应过大，超过本次读取上限。', {code:'RESPONSE_LIMIT'});
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
  return Buffer.concat(chunks, size);
}

export function isBiliCdn(url) {
  return url.protocol==='https:' && !url.port && !url.username && !url.password
    && ['bilibili.com','hdslb.com'].some(suffix=>url.hostname===suffix || url.hostname.endsWith('.'+suffix));
}
const MIXIN = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
export function signWbi(params, images, now = Date.now()) {
  const raw = [images?.img_url, images?.sub_url].map(x => String(x ?? '').split('/').at(-1).split('.')[0]).join('');
  if (raw.length !== 64) throw new BiliError('B 站没有提供请求所需的签名密钥。', {code:'UPSTREAM_RESPONSE'});
  const key = MIXIN.map(i => raw[i]).join('').slice(0,32);
  const values = {...params, wts: Math.floor(now / 1000)}; delete values.w_rid;
  const query = Object.keys(values).sort().map(k => `${encodeURIComponent(k)}=${encodeURIComponent(String(values[k]).replace(/[!'()*]/g,''))}`).join('&');
  return `${query}&w_rid=${createHash('md5').update(query+key).digest('hex')}`;
}
export const isBvid = value => typeof value === 'string' && BV_ID.test(value);

export function videoId(input) {
  const text = String(input ?? '').trim();
  if (isBvid(text)) return text;
  const code = 'INVALID_VIDEO_ID';
  let url;
  try { url = new URL(text); }
  catch { throw new BiliError('video 格式不正确：请输入 BV 开头、后接 10 位字母或数字的 BV 号，或 B 站视频链接。', {code}); }
  if (!['www.bilibili.com','bilibili.com','m.bilibili.com'].includes(url.hostname) || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new BiliError('video 只接受 B 站的 HTTPS 视频链接。', {code});
  }
  const id = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/)?.[1];
  if (!id) throw new BiliError('video 链接的 /video/ 路径中没有格式有效的 BV 号。', {code});
  return id;
}

export function integer(value, fallback, max = 50, field = '参数') {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new BiliError(`${field} 必须是 1–${max} 的整数。`, {code:'INVALID_ARGUMENT'});
  }
  return n;
}

function partFromUrl(input, bvid) {
  const text = String(input).trim();
  return text === bvid ? null : new URL(text).searchParams.get('p');
}

export function videoPart(input, part) {
  const bvid = videoId(input);
  if (part !== undefined) return integer(part, 1, 200, 'part');
  const fromUrl = partFromUrl(input, bvid);
  return fromUrl && /^[0-9]+$/.test(fromUrl) ? integer(fromUrl, 1, 200, 'part') : 1;
}

export function requireVideoPart(info, part) {
  const partNumber = row => row.page ?? row.part;
  const selected = info.parts.find(row => partNumber(row) === part);
  if (selected) return selected;
  throw new BiliError(`找不到第 ${part} P，请从可用分 P 中选择。`, {
    code:'PART_NOT_FOUND', part, availableParts:info.parts.map(partNumber),
    ...(info.totalParts == null ? {} : {totalParts:info.totalParts}),
  });
}
export function videoWindow(args, duration, defaultLength, maxLength = Infinity) {
  const {from = 0, to: requestedTo = from + defaultLength} = args;
  if (!Number.isFinite(from) || from < 0) {
    throw new BiliError('from 必须是非负秒数', {code:'INVALID_WINDOW', field:'from'});
  }
  if (!Number.isFinite(requestedTo) || requestedTo <= from) {
    throw new BiliError('to 必须大于 from，区间须长于 0 秒', {code:'INVALID_WINDOW', field:'to', from, requestedTo});
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new BiliError('B 站没有提供有效的分 P 时长', {code:'DURATION_UNAVAILABLE'});
  }
  if (from >= duration) {
    throw new BiliError('from 已到达或超出本分 P 的片尾，无法取到长于 0 秒的区间', {code:'WINDOW_OUTSIDE_PART', field:'from', from, duration});
  }
  const to = Math.min(requestedTo, duration, from + maxLength);
  return {from, to, requestedTo};
}
export const cleanText = (x, max = 600) => String(x ?? '').replace(/<[^>]*>/g,'').slice(0,max);
export function brief(v) {
  const bvid = isBvid(v?.bvid) ? v.bvid : null;
  return {bvid, title:cleanText(v?.title), uploader:cleanText(v?.owner?.name ?? v?.author),
    mid:v?.owner?.mid ?? v?.mid ?? null, duration:v?.duration ?? v?.length ?? null,
    views:v?.stat?.view ?? v?.play ?? null, url:bvid ? `https://www.bilibili.com/video/${bvid}` : null};
}

function responseList(value, name) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new BiliError(`B 站返回了无法识别的${name}。`, {code:'UPSTREAM_RESPONSE'});
  return value;
}
export class BiliApi {
  constructor({cookie = async () => '', fetch = globalThis.fetch, now = Date.now, gap = 350} = {}) { Object.assign(this,{cookie,fetch,now,gap}); this.tail=Promise.resolve(); this.last=0; this.blockedUntil=0; }
  #rateLimit(message, details={}) {
    return new BiliError(message, {
      code:'RATE_LIMITED', retryAfterSeconds:Math.ceil((this.blockedUntil-this.now())/1000), ...details,
    });
  }
  #requestBuffered(getUrl, {authenticated=false, json=false, maxBytes=MAX_JSON_BYTES, signal, headers} = {}) {
    const task = this.tail.then(async () => {
      signal?.throwIfAborted();
      if (this.now() < this.blockedUntil) throw this.#rateLimit('B 站风控冷却中，请稍后再试。');
      const wait = this.gap - (this.now()-this.last);
      if (wait > 0) await delay(wait, undefined, {signal});
      const cookie = authenticated ? await this.cookie() : '';
      signal?.throwIfAborted();
      const url = getUrl();
      const path = new URL(url).pathname;
      const timeout = AbortSignal.timeout(20000);
      const requestHeaders = {'user-agent':'Mozilla/5.0', referer:'https://www.bilibili.com/'};
      if (headers) {
        const allowed = new Headers(headers);
        for (const name of ['user-agent', 'referer', 'accept']) {
          if (allowed.has(name)) requestHeaders[name] = allowed.get(name);
        }
      }
      if (cookie) requestHeaders.cookie = cookie;
      this.last = this.now();
      let response;
      try {
        response = await this.fetch(url, {
          redirect:'error', signal:signal ? AbortSignal.any([timeout, signal]) : timeout, headers:requestHeaders,
        });
      } catch (error) {
        throw networkError(error, signal, timeout);
      }
      signal?.throwIfAborted();
      if (!response.ok) {
        void response.body?.cancel().catch(()=>{});
        if ([412,429].includes(response.status)) {
          this.blockedUntil = this.now() + 600000;
          throw this.#rateLimit('B 站限流，已停止请求十分钟。', {httpStatus:response.status});
        }
        throw requestError(path, {httpStatus:response.status});
      }
      let bytes;
      try { bytes = await readBody(response, maxBytes); }
      catch (error) { throw networkError(error, signal, timeout); }
      signal?.throwIfAborted();
      if (!json) return bytes;
      let body;
      try { body = JSON.parse(bytes.toString('utf8')); }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new BiliError('B 站返回的数据无法解析。', {code:'UPSTREAM_RESPONSE'});
      }
      if (RISK_CODES.has(body?.code)) {
        this.blockedUntil = this.now() + 600000;
        throw this.#rateLimit('B 站风控，已停止请求十分钟。', {apiCode:body.code});
      }
      return body;
    });
    this.tail = task.catch(()=>{});
    return task;
  }
  async request(path, params = {}, {signed=false, signal} = {}) {
    const body = await this.#requestBuffered(()=>{
      const query = signed ? signWbi(params, this.images, this.now()) : new URLSearchParams(params).toString();
      return `${API_ORIGIN}${path}?${query}`;
    }, {authenticated:true, json:true, signal});
    if (!Number.isInteger(body?.code)) throw new BiliError('B 站响应缺少状态码。', {code:'UPSTREAM_RESPONSE'});
    const guestNav = path === '/x/web-interface/nav' && body.code === -101 && body.data?.wbi_img;
    if (body.code!==0 && !guestNav) throw biliApiError(path, body.code);
    if (!body.data || typeof body.data !== 'object') throw new BiliError('B 站响应缺少数据。', {code:'UPSTREAM_RESPONSE'});
    return body.data;
  }
  publicResponse(url, {json, maxBytes, signal, headers} = {}) {
    if (!isBiliCdn(url)) throw new BiliError('资源地址不在 B 站域名范围。', {code:'UPSTREAM_RESPONSE'});
    return this.#requestBuffered(()=>url.href, {json, maxBytes, signal, headers});
  }
  async nav(signal) {
    const d = await this.request('/x/web-interface/nav', {}, {signal});
    if (!d.wbi_img) throw new BiliError('B 站没有提供请求所需的签名密钥。', {code:'UPSTREAM_RESPONSE'});
    this.images = d.wbi_img;
    return d;
  }
  async wbi(path, params, signal) {if(!this.images) await this.nav(signal); return this.request(path,params,{signed:true,signal});}
  async feed({page,limit}={},signal) {
    const p = integer(page, 1, 10000, 'page');
    const count = integer(limit, 12, 30, 'limit');
    const d = await this.wbi('/x/web-interface/wbi/index/top/feed/rcmd', {fresh_type:3, ps:count, fresh_idx:p, fresh_idx_1h:p}, signal);
    const rows = responseList(d.item, '首页推荐');
    const items = rows.filter(row=>isBvid(row?.bvid)).slice(0,count).map(brief);
    return {source:'homepage-recommendations', items, nextPage:rows.length && p<10000 ? p+1 : null};
  }
  async search({query,page}={},signal) {
    if (typeof query !== 'string' || !query.trim() || query.length>200) {
      throw new BiliError('query 需要 1–200 个字符。', {code:'INVALID_ARGUMENT'});
    }
    const p = integer(page, 1, 10000, 'page');
    const d = await this.wbi('/x/web-interface/wbi/search/type', {search_type:'video', keyword:query, page:p, page_size:20}, signal);
    const rows = responseList(d.result, '搜索结果');
    return {items:rows.slice(0,20).map(brief), page:p, nextPage:p<d.numPages && p<10000 ? p+1 : null};
  }
  async video({video,part}={},signal) {
    const bvid = videoId(video);
    const urlPart = partFromUrl(video, bvid);
    const requestedPart = part !== undefined || (urlPart && /^\d+$/.test(urlPart)) ? videoPart(video, part) : undefined;
    const d = await this.request('/x/web-interface/view', {bvid}, {signal});
    if (!d || typeof d !== 'object' || Array.isArray(d) || (d.pages != null && !Array.isArray(d.pages))) {
      throw new BiliError('B 站返回了无法识别的视频信息。', {code:'UPSTREAM_RESPONSE'});
    }
    const pages = responseList(d.pages, '分 P 列表');
    if (pages.some(p=>!Number.isSafeInteger(p?.page) || p.page<1 || !Number.isSafeInteger(p.cid) || p.cid<1)) {
      throw new BiliError('B 站返回了无法识别的分 P 信息。', {code:'UPSTREAM_RESPONSE'});
    }
    const parts = pages.slice(0,200).map(p=>({part:p.page,cid:p.cid,title:cleanText(p.part),duration:p.duration}));
    const info = {...brief({...d,bvid}),aid:d.aid,description:cleanText(d.desc,3000),parts,totalParts:d.videos??parts.length};
    return requestedPart === undefined ? info : {...info,selectedPart:requireVideoPart(info,requestedPart)};
  }
  async related({video}={},signal) {
    const rows = await this.request('/x/web-interface/archive/related', {bvid:videoId(video)}, {signal});
    if (!Array.isArray(rows)) throw new BiliError('B 站返回了无法识别的相关推荐。', {code:'UPSTREAM_RESPONSE'});
    return {items:rows.slice(0,200).map(brief), ...(rows.length>200 ? {sourceTruncated:true} : {})};
  }
  async uploader({mid,page}={},signal) {
    if (!/^[1-9]\d{0,19}$/.test(String(mid??''))) throw new BiliError('mid 必须是有效的 UP 主数字 ID。', {code:'INVALID_ARGUMENT'});
    const p = integer(page, 1, 10000, 'page');
    const d = await this.wbi('/x/space/wbi/arc/search', {mid,pn:p,ps:20,order:'pubdate'}, signal);
    const rows = responseList(d.list?.vlist, 'UP 主投稿');
    return {items:rows.slice(0,20).map(brief), page:p, nextPage:p*20<d.page?.count && p<10000 ? p+1 : null};
  }
  async subtitles({video,part,from,to}={},signal,{info,mediaDuration}={}) {
    const page = videoPart(video, part);
    const v = info ?? await this.video({video,part:page},signal);
    const selected = requireVideoPart(v,page);
    const duration = mediaDuration ?? selected.duration;
    const window = videoWindow({from,to}, duration, 600);
    const result = {bvid:v.bvid, part:page, source:'site', from:window.from, to:window.to};
    const listTracks = async()=>{
      signal?.throwIfAborted();
      const data = await this.wbi('/x/player/wbi/v2',{bvid:v.bvid,cid:selected.cid},signal);
      return Array.isArray(data?.subtitle?.subtitles) ? data.subtitle.subtitles : [];
    };
    const trackUrl = track=>{
      const address = typeof track?.subtitle_url === 'string' ? track.subtitle_url : '';
      try { return new URL(address.startsWith('//') ? 'https:'+address : address); }
      catch { return null; }
    };
    const readTrack = async url=>{
      const body = await this.publicResponse(url,{json:true,signal});
      const rows = Array.isArray(body?.body) ? body.body : [];
      return {rows,verdict:siteSubtitlesBelong(rows,duration)};
    };
    const tracks = await listTracks();
    if (!tracks.length) return {...result, available:false, code:'NO_SUBTITLES', reason:'没有可读取的站点字幕'};
    const track = tracks.find(t=>t?.lan==='zh-CN') ?? tracks.find(t=>String(t?.lan).startsWith('zh')) ?? tracks[0];
    const url = trackUrl(track);
    if (!url) return {...result, available:false, code:'UPSTREAM_RESPONSE', reason:'站点字幕地址无效'};
    let {rows,verdict} = await readTrack(url);
    if (!verdict.ok) {
      // Refresh once, only for a different URL in the selected language.
      const refreshed = await listTracks();
      const next = refreshed.filter(t=>t?.lan===track.lan).map(trackUrl).find(u=>u && u.href!==url.href);
      if (next) ({rows,verdict} = await readTrack(next));
    }
    if (!verdict.ok) {
      const reason = verdict.reasons.includes('overrun') ? '字幕轨时长明显超过本分 P，可能属于其他视频' : '本分 P 的字幕极度稀疏，无法可靠使用';
      return {...result, available:false, code:'SUBTITLE_MISMATCH', reason, subtitleEnd:verdict.lastTo, partDuration:duration};
    }
    if (!rows.length) return {...result, available:false, code:'NO_SUBTITLES', reason:'站点字幕轨为空'};
    const matches = rows.filter(r=>Number.isFinite(r?.from) && Number.isFinite(r?.to)
      && r.from >= 0 && r.to > r.from && r.to > window.from && r.from < window.to)
      .sort((a,b)=>a.from-b.from);
    const lines = matches.map(r=>({from:r.from,to:r.to,text:cleanText(r.content,500)}));
    // Keep both ends of the requested interval represented when sampling for the text budget.
    const textBudget = 16 * 1024;
    const sizeOf = sample=>sample.reduce((n,line)=>n+Buffer.byteLength(JSON.stringify(line),'utf8')+1,0);
    let count = Math.min(lines.length,300);
    let sample = lines;
    for (;;) {
      if (count < lines.length) {
        sample = Array.from({length:count},(_,i)=>lines[Math.round(i*(lines.length-1)/(count-1))]);
      }
      const size = sizeOf(sample);
      // Two bounded cues always fit, including UTF-8 and JSON escaping.
      if (size <= textBudget) break;
      count = Math.max(2,Math.min(count-1,Math.floor(count*textBudget/size)));
    }
    const truncated = sample.length < lines.length || matches.some((r,i)=>cleanText(r.content,501).length > lines[i].text.length);
    const warnings = verdict.soft.map(code=>code==='short-coverage' ? '覆盖时间短' : '内容稀疏');
    return {...result, available:true, language:cleanText(track.lan,50), lines:sample, truncated,
      ...(warnings.length?{warning:`站点字幕${warnings.join('、')}，可能不完整。`}:{}),
      ...(truncated?{matchedLines:lines.length, note:'字幕按文本预算节选，时间范围保持不变。'}:{})};
  }
  async comments({video,page,root}={},signal) {
    const v = await this.video({video:videoId(video)}, signal);
    const p = integer(page, 1, 10000, 'page');
    if (root!==undefined && !/^\d{1,20}$/.test(String(root))) {
      throw new BiliError('无效评论 root：请输入评论的数字 ID。', {code:'INVALID_ARGUMENT'});
    }
    const replyRoot = root!==undefined && /[1-9]/.test(String(root)) ? String(root) : undefined;
    const d = await this.request(replyRoot?'/x/v2/reply/reply':'/x/v2/reply', {
      type:1, oid:v.aid, pn:p, ps:20, sort:2, ...(replyRoot?{root:replyRoot}:{}),
    }, {signal});
    const row = r=>({id:String(r.rpid_str??r.rpid),user:cleanText(r.member?.uname,100),text:cleanText(r.content?.message,2000),likes:r.like,replies:r.rcount});
    const items = responseList(d.replies, '评论列表').filter(Boolean).slice(0,20)
      .map(r=>({...row(r),preview:responseList(r.replies, '回复列表').filter(Boolean).slice(0,3).map(row)}));
    return {items, page:p, nextPage:p*20<(d.page?.count??0) && p<10000 ? p+1 : null};
  }
}
