import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink, readdir, lstat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { discoverYtdlp } from './vendor/storyboard/lib/ytdlp.js';
import { DEFAULT_FFMPEG, DEFAULT_FFPROBE } from './vendor/storyboard/lib/probe.js';
import { biliErrorResult, BiliError, requireVideoPart, videoPart, videoWindow } from './api.mjs';

const privateBin = name => join(homedir(),'.dsh','life-bili','tools',process.platform==='win32'?`${name}.exe`:name);
const ffmpeg = existsSync(privateBin('ffmpeg')) ? privateBin('ffmpeg') : DEFAULT_FFMPEG;
const ffprobe = existsSync(privateBin('ffprobe')) ? privateBin('ffprobe') : DEFAULT_FFPROBE;
const MAX_DOWNLOAD = 500 * 1024 * 1024;
const MAX_STORYBOARD_SECONDS = 600;
const outputError = (code, message, details={}) => new BiliError(message,{code,...details});

export function run(bin,args,{signal,timeoutMs=240000}={}) {
  return new Promise((resolve,reject)=>{
    if (signal?.aborted) { reject(new DOMException('视频处理已取消','AbortError')); return; }
    const child = spawn(bin,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let out = '', failure;
    const stop = error => {
      if (failure) return;
      failure = error;
      if (process.platform==='win32' && child.pid) {
        const killer = spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
        killer.on('error',()=>child.kill());
        killer.on('exit',code=>{ if (code!==0) child.kill(); });
      } else child.kill('SIGKILL');
    };
    const abort = () => stop(new DOMException('视频处理已取消','AbortError'));
    const timer = setTimeout(()=>stop(outputError('VIDEO_TIMEOUT','视频处理超时，可以稍后重试。')),timeoutMs);
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort',abort); };
    child.stdout.on('data',b=>{ out=(out+b).slice(-65536); });
    child.stderr.resume();
    child.once('error',()=>{ cleanup(); reject(failure ?? outputError('VIDEO_PROGRAM_UNAVAILABLE','视频处理程序无法启动。')); });
    child.once('close',code=>{
      cleanup();
      if (failure) reject(failure);
      else if (code===0) resolve(out);
      else reject(outputError('VIDEO_PROCESS_FAILED','视频处理程序未能完成操作。',{exitCode:code}));
    });
    signal?.addEventListener('abort',abort,{once:true});
    if (signal?.aborted) abort();
  });
}

async function checkBinary(bin,signal) {
  try { await run(bin,['-version'],{signal,timeoutMs:10000}); return true; }
  catch { signal?.throwIfAborted(); return false; }
}

export async function prerequisites() {
  let ytdlp = false;
  try { await discoverYtdlp(); ytdlp=true; } catch {}
  const [hasFfmpeg,hasFfprobe] = await Promise.all([checkBinary(ffmpeg),checkBinary(ffprobe)]);
  return {ffmpeg:hasFfmpeg,ffprobe:hasFfprobe,ytdlp};
}

export function storyboard(input,opts,{directory,signal,timeoutMs=240000}={}) {
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker = new Worker(new URL('./storyboard-worker.mjs',import.meta.url), {
      execArgv:[], workerData:{input,...opts},
      env:{...process.env, DSH_FFMPEG_PATH:ffmpeg, DSH_FFPROBE_PATH:ffprobe,
        DSH_VIDEO_CACHE_DIR:join(directory,'cache'), DSH_VIDEO_MEDIA_DIR:join(directory,'media')},
    });
    let settled=false;
    const finish = async (error,value) => {
      if (settled) return;
      settled=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      await worker.terminate().catch(()=>{});
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => void finish(signal.reason);
    const timer = setTimeout(()=>void finish(outputError('STORYBOARD_TIMEOUT','分镜生成超时。')),timeoutMs);
    worker.once('message',m=>void finish(m.error ? outputError(m.code ?? 'STORYBOARD_FAILED',m.error) : null,m));
    worker.once('error',()=>void finish(outputError('STORYBOARD_FAILED','分镜运行时失败。')));
    worker.once('exit',code=>void finish(outputError('STORYBOARD_FAILED','分镜进程提前退出。',{exitCode:code})));
    signal?.addEventListener('abort',abort,{once:true});
    if (signal?.aborted) abort();
  });
}

async function transferVideo({dir,url,credentials,signal}) {
  const cookieFile = join(dir,'cookies.txt');
  const removeCookie = () => unlink(cookieFile).catch(error=>{ if (error.code!=='ENOENT') throw error; });
  let ytdlp;
  try {
    ytdlp = await discoverYtdlp({run:async({bin,prefix},args,{timeoutMs})=>{
      const stdout = await run(bin,[...prefix,...args],{signal,timeoutMs});
      return {stdout};
    }});
  } catch {
    signal.throwIfAborted();
    throw outputError('MISSING_DEPENDENCY','分镜下载需要 yt-dlp。',{dependency:'yt-dlp'});
  }
  signal.throwIfAborted();
  try {
    await mkdir(dir,{recursive:true,mode:0o700});
    if (process.platform==='win32') {
      await run('icacls.exe',[dir,'/inheritance:r','/grant:r',`${process.env.USERDOMAIN}\\${process.env.USERNAME}:(OI)(CI)F`],{signal,timeoutMs:10000});
    }
    if (credentials) {
      const rows = [['SESSDATA',credentials.sessdata],['bili_jct',credentials.bili_jct],['buvid3',credentials.buvid3]]
        .filter(([,value])=>value).map(([name,value])=>`.bilibili.com\tTRUE\t/\tTRUE\t0\t${name}\t${value}`);
      await writeFile(cookieFile,'# Netscape HTTP Cookie File\n'+rows.join('\n')+'\n',{mode:0o600,flag:'wx'});
    }
    await run(ytdlp.bin,[...ytdlp.prefix,'--ignore-config','--no-playlist','--no-progress','--no-warnings',
      '--socket-timeout','20','--retries','0','--max-filesize','500M','--ffmpeg-location',ffmpeg,
      '-f','best[height<=480]/bestvideo[height<=480]+bestaudio/best','--merge-output-format','mp4',
      '-o',join(dir,'video.%(ext)s'),...(credentials?['--cookies',cookieFile]:[]),url],{signal});
    const files = (await readdir(dir)).filter(f=>/^video\.(mp4|mkv|webm|flv)$/.test(f));
    if (files.length!==1) throw outputError('VIDEO_DOWNLOAD_EMPTY','B 站下载没有生成可用视频，可能触及 500 MiB 下载上限。');
    const media = join(dir,files[0]);
    const entry = await lstat(media);
    if (!entry.isFile() || entry.size===0 || entry.size>MAX_DOWNLOAD) {
      throw outputError('VIDEO_DOWNLOAD_INVALID','下载的视频不可用，或超过 500 MiB 上限。');
    }
    return media;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof BiliError && !['VIDEO_PROCESS_FAILED','VIDEO_PROGRAM_UNAVAILABLE'].includes(error.code)) throw error;
    if (error?.code==='VIDEO_PROGRAM_UNAVAILABLE') throw outputError('VIDEO_PROGRAM_UNAVAILABLE','无法启动 yt-dlp 或保护下载目录所需的系统程序。');
    throw outputError('VIDEO_DOWNLOAD_FAILED','B 站视频下载失败。请确认视频仍可播放，或稍后再试。');
  } finally {
    await removeCookie().catch(()=>{ throw outputError('VIDEO_CREDENTIAL_CLEANUP_FAILED','视频下载凭据清理失败。'); });
  }
}

function awaitTransfer(promise, signal) {
  signal?.throwIfAborted();
  if (!signal) return promise;
  return new Promise((resolve,reject)=>{
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

export function createWatch({api,login,directory,active,saveImages,signal:hostSignal,
  transfer=transferVideo,generate=storyboard}) {
  const downloads = new Map();
  const scopeKey = randomBytes(32);
  const credentialScope = value => value ? createHmac('sha256',scopeKey)
    .update(JSON.stringify([value.sessdata,value.bili_jct,value.buvid3])).digest('hex') : 'anonymous';
  const forget = entry => { if (downloads.get(entry.key)===entry) downloads.delete(entry.key); };
  const stopUsing = entry => {
    entry.users--;
    if (entry.users) return;
    if (!entry.finished) entry.controller.abort(new DOMException('视频下载已取消','AbortError'));
    else active.delete(entry.name);
  };
  const start = (key,url,credentials) => {
    const name = `watch-${randomUUID()}`;
    const controller = new AbortController();
    const signal = hostSignal ? AbortSignal.any([hostSignal,controller.signal]) : controller.signal;
    const entry = {key,name,users:0,finished:false,path:null,controller};
    active.add(name);
    entry.promise = Promise.resolve().then(()=>transfer({dir:join(directory,name),url,credentials,signal}))
      .then(path=>{ signal.throwIfAborted(); entry.path=path; return path; })
      .catch(error=>{ forget(entry); throw error; })
      .finally(()=>{ entry.finished=true; if (!entry.users) active.delete(name); });
    downloads.set(key,entry);
    // Entries are process-local. The existing retention task owns files on disk.
    for (const candidate of downloads.values()) {
      if (downloads.size<=64) break;
      if (candidate.finished && !candidate.users) forget(candidate);
    }
    return entry;
  };
  const acquire = async (key,url,credentials,signal) => {
    for (;;) {
      signal?.throwIfAborted();
      let entry = downloads.get(key);
      if (entry?.controller.signal.aborted && !entry.finished) {
        // Let the cancelled transfer and its credential cleanup finish before replacing it.
        await awaitTransfer(entry.promise.catch(()=>{}),signal);
        continue;
      }
      // Cleanup reserves the directory in `active` while it removes expired files.
      if (!entry || entry.finished && !entry.users && active.has(entry.name)) entry=start(key,url,credentials);
      const reused = entry.finished;
      const dir = join(directory,entry.name);
      entry.users++;
      active.add(entry.name);
      let leased = false;
      try {
        const path = await awaitTransfer(entry.promise,signal);
        const folder = await lstat(dir).catch(()=>null);
        const file = await lstat(path).catch(()=>null);
        signal?.throwIfAborted();
        if (dirname(path)===dir && folder?.isDirectory() && file?.isFile() && file.size>0 && file.size<=MAX_DOWNLOAD) {
          leased = true;
          return {path,dir,release:()=>stopUsing(entry)};
        }
        forget(entry);
        if (!reused) throw outputError('VIDEO_DOWNLOAD_INVALID','下载的视频文件不可用。');
      } finally {
        if (!leased) stopUsing(entry);
      }
    }
  };

  return async function watch(args, executionSignal, {includeSubtitles=true,maxSheets=4}={}) {
    const signal = hostSignal && executionSignal ? AbortSignal.any([hostSignal,executionSignal]) : hostSignal ?? executionSignal;
    signal?.throwIfAborted();
    const part = videoPart(args.video,args.part);
    const info = await api.video({video:args.video,part},signal);
    const selected = requireVideoPart(info,part);
    const window = videoWindow(args,selected.duration,180,MAX_STORYBOARD_SECONDS);
    const credentials = await login.read();
    const scope = credentialScope(credentials);
    // CID also guards against reusing an old P after the uploader replaces it.
    const key = JSON.stringify([info.bvid,part,selected.cid,scope]);
    const url = `https://www.bilibili.com/video/${info.bvid}?p=${part}`;
    const lease = await acquire(key,url,credentials,signal);
    try {
      const sheets = Number.isSafeInteger(maxSheets) ? Math.max(1,Math.min(maxSheets,4)) : 4;
      let output;
      try {
        output = await generate(lease.path,{from:window.from,to:window.to,maxSheets:sheets},{directory:lease.dir,signal});
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.code==='STORYBOARD_FAILED' && generate===storyboard) {
          const [hasFfmpeg,hasFfprobe] = await Promise.all([checkBinary(ffmpeg,signal),checkBinary(ffprobe,signal)]);
          const missing = [!hasFfmpeg && 'ffmpeg',!hasFfprobe && 'ffprobe'].filter(Boolean);
          if (missing.length) throw outputError('MISSING_DEPENDENCY',`生成分镜需要 ${missing.join(' 和 ')}。`,{dependencies:missing});
        }
        throw error;
      }
      signal?.throwIfAborted();
      const {from,to} = output.window ?? {};
      const duration = output.duration;
      if (!Number.isFinite(from) || !Number.isFinite(to) || !(to>from) || !Number.isFinite(duration) || to>duration) {
        throw outputError('STORYBOARD_FAILED','分镜没有返回有效的取帧区间。');
      }
      if (window.from>=duration) {
        throw outputError('WINDOW_OUTSIDE_PART','from 已到达或超出下载视频的片尾。',{field:'from',from:window.from,duration});
      }
      const tolerance = 1e-9;
      const nextFrom = to+tolerance < Math.min(duration,selected.duration) ? to : null;
      const clipped = Math.abs(from-window.from)>tolerance || Math.abs(to-window.requestedTo)>tolerance;
      const coverage = {from,to,frames:output.frames,duration};
      const subtitles = !includeSubtitles ? undefined : await (async()=>{
        const timeout = AbortSignal.timeout(15000);
        const captionSignal = signal ? AbortSignal.any([signal,timeout]) : timeout;
        try {
          return await api.subtitles({video:args.video,part,from,to},captionSignal,{info,mediaDuration:duration});
        } catch (error) {
          signal?.throwIfAborted();
          return {source:'site',part,from,to,...(timeout.aborted
            ? {available:false,code:'TIMEOUT',reason:'站点字幕请求超时。'}
            : (biliErrorResult(error) ?? {available:false,code:'SUBTITLES_FAILED',reason:'站点字幕暂不可读。'}))};
        }
      })();
      signal?.throwIfAborted();
      if (credentialScope(await login.read())!==scope) {
        throw outputError('VIDEO_ACCOUNT_CHANGED','B 站账号状态在处理期间发生变化，请重试。');
      }
      signal?.throwIfAborted();
      const images = await saveImages(output.images);
      signal?.throwIfAborted();
      return {bvid:info.bvid,title:info.title,part,from,to,requestedFrom:window.from,requestedTo:window.requestedTo,
        status:'storyboard-delivered',clipped,coverage,note:'画面为此区间内的采样帧。',manifest:output.manifest,images,
        nextFrom,...(subtitles ? {subtitles} : {})};
    } finally { lease.release(); }
  };
}
