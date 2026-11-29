import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, access, utimes } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BiliApi, BiliError } from '../src/api.mjs';
import { cleanupDownloads } from '../src/storage.mjs';
import { createWatch } from '../src/watch.mjs';

const video = 'BV1QoxX6NEGk';
const url = `https://www.bilibili.com/video/${video}?p=2`;
const metadata = {bvid:video,title:'A two-part video',duration:1600,
  parts:[{part:1,cid:11,duration:900},{part:2,cid:22,duration:700}],totalParts:2};
const grant = Object.freeze({sessdata:'fixture-session',bili_jct:'fixture-jct',buvid3:'fixture-browser'});
const defer = () => {
  let resolve;
  const promise = new Promise(r=>{resolve=r;});
  return {promise,resolve};
};

async function setup(t,{onTransfer,onGenerate,onSubtitles,signal}={}) {
  const directory = await mkdtemp(join(tmpdir(),'dsh-bili-watch '));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const transfers=[], generated=[], captions=[], saved=[], active=new Set();
  let auth = null;
  const watch = createWatch({directory,active,signal,login:{read:async()=>auth},api:{
    async video() {return metadata;},
    async subtitles(args,callerSignal,options) {
      captions.push({args,options});
      if (onSubtitles) return onSubtitles(args,callerSignal,options);
      return {available:true,source:'site',from:args.from,to:args.to,lines:[{from:args.from,to:args.to,text:'matching captions'}]};
    },
  }, async transfer({dir,url,credentials,signal}) {
    transfers.push({dir,url,credentials,signal});
    await onTransfer?.(signal);
    signal.throwIfAborted();
    await mkdir(dir);
    const path=join(dir,'video.mp4');
    await writeFile(path,'media');
    return path;
  }, async generate(path,opts,context) {
    generated.push({path,opts});
    await access(path);
    const result = onGenerate ? await onGenerate(path,opts,context) : null;
    return result ?? {window:{from:opts.from,to:opts.to},duration:700,frames:12,manifest:'coverage',images:[{png:'fixture'}]};
  }, async saveImages(images) { saved.push(...images); return ['attachment']; }});
  return {watch,transfers,generated,captions,saved,active,directory,setAuth:value=>{auth=value;}};
}

test('storyboard caps work at 600 seconds and returns the actual range, captions and continuation',async t=>{
  const f=await setup(t,{onGenerate:async()=>({window:{from:0,to:599.9},duration:699.8,frames:8,manifest:'coverage',images:[{png:'fixture'}]})});
  const result=await f.watch({video:url,from:0,to:900},undefined,{maxSheets:2});
  assert.equal(f.transfers[0].url,url);
  assert.deepEqual(f.generated[0].opts,{from:0,to:600,maxSheets:2});
  assert.deepEqual(result.coverage,{from:0,to:599.9,frames:8,duration:699.8});
  assert.deepEqual([result.from,result.to,result.requestedFrom,result.requestedTo,result.clipped,result.nextFrom],[0,599.9,0,900,true,599.9]);
  assert.deepEqual(f.captions[0],{args:{video:url,part:2,from:0,to:599.9},options:{info:metadata,mediaDuration:699.8}});
  assert.equal(result.subtitles.lines[0].text,'matching captions');
  assert.equal(f.active.size,0);
});

test('missing captions or a failed subtitle request leaves the storyboard and actual tail available',async t=>{
  let attempt=0;
  const f=await setup(t,{onGenerate:async()=>({window:{from:680,to:699.75},duration:699.75,frames:4,manifest:'coverage',images:[{png:'fixture'}]}),
    onSubtitles:async()=>{
      if (++attempt===1) throw new BiliError('字幕请求暂时限流',{code:'RATE_LIMITED',retryAfterSeconds:60});
      return {available:false,reason:'没有可读取字幕；未调用转写'};
    }});
  const args={video,url,part:2,from:680,to:99999};
  const result=await f.watch(args);
  assert.deepEqual([result.to,result.clipped,result.nextFrom,result.images.length],[699.75,true,null,1]);
  assert.deepEqual(result.subtitles,{part:2,from:680,to:699.75,source:'site',available:false,
    code:'RATE_LIMITED',reason:'字幕请求暂时限流',retryAfterSeconds:60});
  assert.equal((await f.watch(args)).subtitles.available,false);
  assert.equal(f.transfers.length,1);
  assert.equal((await f.watch(args,undefined,{includeSubtitles:false})).subtitles,undefined);
  assert.equal(f.captions.length,2);
});

test('short ranges report the expanded render and captions, and requests beyond media EOF are rejected',async t=>{
  const f=await setup(t,{onGenerate:async()=>({window:{from:1,to:1.2},duration:5,frames:4,manifest:'coverage',images:[{png:'fixture'}]})});
  const result=await f.watch({video:url,from:1,to:1.05});
  assert.deepEqual([result.from,result.to,result.requestedTo,result.clipped,result.nextFrom],[1,1.2,1.05,true,1.2]);
  assert.equal(f.captions[0].args.to,1.2);
  await assert.rejects(f.watch({video:url,from:5.5,to:6}),{code:'WINDOW_OUTSIDE_PART',details:{field:'from',from:5.5,duration:5}});
  assert.equal(f.captions.length,1);
  assert.equal(f.saved.length,1);
  assert.equal(f.active.size,0);
});

test('concurrent calls share a transfer and caller cancellation leaves another waiter running',async t=>{
  const started=defer(), done=defer();
  const f=await setup(t,{onTransfer:async()=>{started.resolve();await done.promise;}});
  const caller=new AbortController();
  const cancelled=f.watch({video:url,from:10,to:20},caller.signal);
  const remaining=f.watch({video,part:2,from:30,to:40});
  await started.promise;
  await settle();
  caller.abort();
  await assert.rejects(cancelled,{name:'AbortError'});
  assert.equal(f.transfers.length,1);
  assert.equal(f.transfers[0].signal.aborted,false);
  done.resolve();
  await remaining;
  await f.watch({video:url,from:50,to:60});
  assert.equal(f.transfers.length,1);
  assert.equal(f.generated.length,2);
  assert.equal(f.active.size,0);
});

test('a cancelled last waiter drains its transfer before replacement, and host abort stops it',async t=>{
  const started=defer(), stopped=defer(), drain=defer();
  const host=new AbortController(), first=new AbortController();
  let attempts=0;
  const f=await setup(t,{signal:host.signal,onTransfer:async signal=>{
    if (++attempts===1) {
      started.resolve();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      stopped.resolve();
      await drain.promise;
    } else if (attempts===3) {
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    }
  }});
  const cancelled=f.watch({video:url},first.signal);
  await started.promise;
  first.abort();
  await assert.rejects(cancelled,{name:'AbortError'});
  await stopped.promise;
  const replacement=f.watch({video:url});
  await settle();
  assert.equal(attempts,1);
  drain.resolve();
  await replacement;
  const pending=f.watch({video,part:1});
  await settle();
  assert.equal(attempts,3);
  host.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await settle();
  assert.equal(f.transfers.at(-1).signal.aborted,true);
  assert.equal(f.active.size,0);
});

test('downloads are scoped to credentials, selected parts, and the watch instance',async t=>{
  const f=await setup(t);
  await f.watch({video});
  f.setAuth(grant);
  await f.watch({video});
  await f.watch({video,part:2});
  await f.watch({video,from:40});
  f.setAuth({...grant,sessdata:'a distinct fixture session'});
  await f.watch({video});
  f.setAuth(null);
  await f.watch({video});
  assert.deepEqual(f.transfers.map(x=>[new URL(x.url).searchParams.get('p'),x.credentials?.sessdata]),[
    ['1',undefined],['1',grant.sessdata],['2',grant.sessdata],['1','a distinct fixture session'],
  ]);
  const other=await setup(t);
  await other.watch({video});
  assert.equal(other.transfers.length,1);
});

test('a grant change during rendering prevents delivery under the new credential scope',async t=>{
  const rendering=defer(), finish=defer();
  const f=await setup(t,{onGenerate:async()=>{rendering.resolve();await finish.promise;}});
  f.setAuth(grant);
  const pending=f.watch({video});
  await rendering.promise;
  f.setAuth(null);
  finish.resolve();
  await assert.rejects(pending,{code:'VIDEO_ACCOUNT_CHANGED'});
  assert.equal(f.saved.length,0);
  await f.watch({video});
  assert.equal(f.transfers.length,2);
});

test('retention skips active downloads and expired entries can be downloaded again',async t=>{
  const entered=defer(), done=defer();
  const f=await setup(t,{onGenerate:async()=>{entered.resolve();await done.promise;}});
  const pending=f.watch({video:url});
  await entered.promise;
  const dir=f.transfers[0].dir;
  await utimes(dir,new Date(0),new Date(0));
  assert.equal((await cleanupDownloads(f.directory,1,f.active)).removed,0);
  done.resolve();
  await pending;
  assert.equal((await cleanupDownloads(f.directory,1,f.active)).removed,1);
  await f.watch({video:url});
  assert.equal(f.transfers.length,2);
  assert.equal(f.active.size,0);
});

test('bounded subtitle output preserves the complete requested 0–900 window',async()=>{
  const api=new BiliApi();
  api.video=async()=>metadata;
  api.wbi=async()=>({subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'https://aisubtitle.hdslb.com/track'}]}});
  api.publicResponse=async()=>({body:Array.from({length:900},(_,i)=>({from:i,to:i+1,content:'原声台词'.repeat(130)}))});
  const result=await api.subtitles({video,from:0,to:900});
  assert.deepEqual([result.from,result.to,result.available,result.truncated,result.matchedLines],[0,900,true,true,900]);
  assert.deepEqual([result.lines.at(0).from,result.lines.at(-1).to],[0,900]);
  assert.ok(Buffer.byteLength(JSON.stringify(result.lines),'utf8')<=16*1024+1);
  await assert.rejects(api.subtitles({video,from:800,to:700}),{code:'INVALID_WINDOW',details:{field:'to',from:800,requestedTo:700}});
  await assert.rejects(api.subtitles({video,from:900}),{code:'WINDOW_OUTSIDE_PART'});
});
