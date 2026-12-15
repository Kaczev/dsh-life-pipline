import test from 'node:test';
import assert from 'node:assert/strict';
import { BiliApi, BiliError } from '../src/api.mjs';
import { createTools } from '../src/tools.mjs';
import { createSiteMedia } from '../src/site-media.mjs';

const bvid = 'BV1xx411c7mD';
const video = `https://www.bilibili.com/video/${bvid}?p=2`;
const pages = [1,2].map(page=>({cid:10+page,page,part:`Part ${page}`,duration:80}));
const apiResponse = data=>Response.json({code:0,data});
const jpeg = Buffer.from([255,216,255,217]);
const shot = (image=['//bimp.hdslb.com/sheet.jpg'])=>apiResponse({
  image, index:[0,0,16], img_x_len:2, img_y_len:2, img_x_size:480, img_y_size:270,
});

function setup(handle, watch) {
  const requests=[], saved=[];
  let cookieReads=0;
  const api = new BiliApi({gap:0, now:()=>0, cookie:async()=>{cookieReads++;return 'test=account';}, fetch:async(input,options)=>{
    const url = new URL(input);
    requests.push({url,options});
    assert.equal(options.redirect,'error');
    assert.ok(options.signal instanceof AbortSignal);
    return handle(url,options);
  }});
  const site = createSiteMedia({api, watch, saveImages:async items=>{
    saved.push(...items);
    return items.map(item=>({attachmentId:item.name}));
  }});
  return {api,site,requests,saved,cookieReads:()=>cookieReads};
}

test('index keeps duplicate timestamps and maps sheets to attachment positions',async()=>{
  const {site, requests, saved, cookieReads}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
    if (url.pathname.endsWith('/videoshot')) return shot();
    return new Response(jpeg);
  });
  const one=await site.index({video});
  assert.equal(one.requested,2);
  assert.equal(requests[1].url.searchParams.get('cid'),'12');
  const all=await site.index({video,part:'all'});
  assert.equal(all.totalParts,2);
  assert.equal(all.nextPart,null);
  assert.deepEqual(all.parts.map(p=>[p.part,p.firstImage,p.sheetCount,p.timestamps]),[[1,1,1,[0,0,16]],[2,2,1,[0,0,16]]]);
  assert.equal(all.parts[0].gap.worst,16);
  assert.match(all.parts[0].warnings[0],/bili_video/);
  assert.deepEqual(all.images.map(img=>img.attachmentId),[`bili-index-${bvid}-p1-1.jpg`,`bili-index-${bvid}-p2-1.jpg`]);
  assert.equal(requests.filter(r=>r.url.pathname.endsWith('/pagelist')).length,2);
  assert(saved.every(item=>item.mediaType==='image/jpeg' && item.data.equals(jpeg)));
  assert(requests.every(r=>r.options.headers.cookie===undefined));
  assert.equal(cookieReads(),0);
});

test('index trims only a small surplus at the tail, preserving duplicate opening frames and avoiding fallback',async()=>{
  for (const extra of [1,3,4]) {
    const {site,requests}=setup(url=>{
      if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
      if (url.pathname.endsWith('/videoshot')) return apiResponse({
        image:['//bimp.hdslb.com/sheet.jpg'], img_x_len:2, img_y_len:2,
        index:[0,0,8,12,16,20,24,28].slice(0,4+extra),
      });
      return new Response(jpeg);
    });
    const result=await site.index({video});
    if (extra===4) {
      assert.equal(result.code,'INDEX_UNAVAILABLE');
      assert.equal(result.images.length,0);
    } else {
      assert.deepEqual(result.parts[0]?.timestamps,[0,0,8,12]);
      assert.equal(result.images.length,1);
      assert.match(result.parts[0].warnings.join(' '),/截尾/);
      assert.equal(requests.filter(r=>r.url.pathname.endsWith('/videoshot')).length,1);
    }
  }
});

test('trimmed timestamps count against the combined budget before downloading sheets',async()=>{
  const {site,requests}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
    if (url.pathname.endsWith('/videoshot')) return apiResponse({
      image:['//bimp.hdslb.com/sheet.jpg'],img_x_len:100,img_y_len:100,
      index:Array.from({length:10001},(_,i)=>i),
    });
    return new Response(jpeg);
  });
  const result=await site.index({video:bvid,part:'all'});
  assert.equal(result.parts[0]?.timestamps.length,10000);
  assert.equal(result.nextPart,2);
  assert.equal(result.failures[0].code,'RESPONSE_LIMIT');
  assert.equal(requests.filter(r=>r.url.hostname==='bimp.hdslb.com').length,1);
});

test('oversized all-part index returns completed parts and where to resume',async()=>{
  const manyPages=Array.from({length:17},(_,i)=>({cid:i+1,page:i+1,duration:80}));
  const {site, requests}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(manyPages);
    if (url.pathname.endsWith('/videoshot')) return shot();
    return new Response(jpeg);
  });
  const result=await site.index({video:bvid,part:'all'});
  assert.equal(result.totalParts,17);
  assert.equal(result.parts.length,16);
  assert.equal(result.images.length,16);
  assert.equal(result.nextPart,17);
  assert.equal(requests.filter(r=>r.url.hostname==='bimp.hdslb.com').length,16);
  const remaining=await site.index({video:result.nextVideo,part:'all'});
  assert.deepEqual(remaining.parts.map(p=>p.part),[17]);
  assert.equal(remaining.nextPart,null);
});

test('public media rejects unsafe sheet URLs before fetching them',async()=>{
  for (const sheet of ['https://evil.example/sheet.jpg','https://bimp.hdslb.com:8443/sheet.jpg','https://test@bimp.hdslb.com/sheet.jpg']) {
    const {site,requests}=setup(url=>url.pathname.endsWith('/pagelist')?apiResponse(pages):shot([sheet]));
    const result=await site.index({video});
    assert.equal(result.code,'UPSTREAM_RESPONSE');
    assert.match(result.reason,/域名/);
    assert.equal(requests.length,2);
  }
});

test('index requests share site cooldown with the original browsing calls',async()=>{
  const {site,api,requests,saved}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
    return Response.json({code:-352});
  },()=>assert.fail('rate-limited calls must not generate a storyboard'));
  const index=await site.index({video});
  assert.equal(index.code,'RATE_LIMITED');
  assert.equal(index.retryAfterSeconds,600);
  await assert.rejects(api.video({video}),/冷却/);
  assert.equal(requests.length,2);
  assert.equal(saved.length,0);
});

test('danmaku uses the selected part and does not compare a part with the entire video',async()=>{
  let partCount;
  const {site,requests,cookieReads}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
    if (url.pathname.endsWith('/view')) return apiResponse({stat:{danmaku:10000},pages:[pages[0],{...pages[1],danmaku:partCount}]});
    assert.equal(url.href,'https://comment.bilibili.com/12.xml');
    return new Response('<i><d p="1.2,1,25,1,1,0,x,4">Here is a viewer comment.</d></i>');
  });
  const unknown=await site.danmaku({video});
  assert.equal(unknown.part,2);
  assert.equal(unknown.fetched,1);
  assert.equal(unknown.siteCount,null);
  assert.deepEqual(unknown.messages,[{time:1.2,text:'Here is a viewer comment.'}]);
  assert.equal(unknown.text,undefined);
  assert.equal(unknown.sampled,undefined);
  partCount=100;
  const known=await site.danmaku({video});
  assert.equal(known.siteCount,100);
  assert.equal(known.sampled,true);
  assert(requests.every(r=>r.options.headers.cookie===undefined));
  assert.equal(cookieReads(),0);
});

test('the empty videoshot table from the main session falls back in the same call',async()=>{
  const id='BV1QoxX6NEGk';
  const {api,site,requests,saved}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse([{page:1,cid:43327030968,duration:241}]);
    assert.equal(url.searchParams.get('index'),'1');
    return apiResponse({image:['//bimp.hdslb.com/1.jpg','//bimp.hdslb.com/2.jpg'],index:[],img_x_len:10,img_y_len:10});
  },async args=>{
    assert.deepEqual(args,{video:id,part:1,from:0,to:180});
    return {part:1,coverage:{from:0,to:180},nextFrom:180,images:[{attachmentId:'storyboard'}]};
  });
  const [,tool]=createTools({api,site});
  const result=await tool.execute({video:id,action:'index'});
  assert.equal(result.available,true);
  assert.deepEqual(result.parts,[]);
  assert.equal(result.failures[0].code,'INDEX_UNAVAILABLE');
  assert.deepEqual(result.storyboards,[{part:1,source:'storyboard',firstImage:1,sheetCount:1,coverage:{from:0,to:180},nextFrom:180}]);
  assert.deepEqual(result.images,[{attachmentId:'storyboard'}]);
  assert.equal(requests.filter(r=>r.url.pathname.endsWith('/videoshot')).length,3);
  assert.equal(saved.length,0);
});

test('all-part index keeps successful parts and falls back for at most one missing table',async()=>{
  const calls=[];
  const {site}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse([...pages,{page:3,cid:13,duration:80}]);
    if (url.pathname.endsWith('/videoshot')) {
      if (url.searchParams.get('cid')==='11') return shot();
      return apiResponse({image:['//bimp.hdslb.com/1.jpg'],index:[],img_x_len:2,img_y_len:2});
    }
    return new Response(jpeg);
  },async (args,_signal,opts)=>{
    calls.push(args.part);
    assert.equal(opts.maxSheets,15);
    return {part:args.part,coverage:{from:0,to:80},images:[{attachmentId:'p2-storyboard'}]};
  });
  const result=await site.index({video:bvid,part:'all'});
  assert.deepEqual(calls,[2]);
  assert.deepEqual(result.parts.map(p=>[p.part,p.firstImage]),[[1,1]]);
  assert.deepEqual(result.storyboards.map(p=>[p.part,p.firstImage]),[[2,2]]);
  assert.deepEqual(result.failures.map(f=>[f.part,f.code]),[[2,'INDEX_UNAVAILABLE'],[3,'INDEX_UNAVAILABLE']]);
  assert.deepEqual(result.images.map(a=>a.attachmentId),[`bili-index-${bvid}-p1-1.jpg`,'p2-storyboard']);
});

test('later rate limiting preserves partial index and skips any fallback',async()=>{
  const many=[...pages,{page:3,cid:13,duration:80}];
  const {site}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(many);
    if (url.pathname.endsWith('/videoshot')) {
      switch (url.searchParams.get('cid')) {
        case '11': return shot();
        case '12': return apiResponse({image:[],index:[]});
        default: return Response.json({code:-352});
      }
    }
    return new Response(jpeg);
  },()=>assert.fail('must honor the shared cooldown'));
  const result=await site.index({video:bvid,part:'all'});
  assert.deepEqual(result.parts.map(p=>p.part),[1]);
  assert.deepEqual(result.failures.map(f=>[f.part,f.code]),[[2,'INDEX_UNAVAILABLE'],[3,'RATE_LIMITED']]);
  assert.equal(result.nextPart,3);
  assert.equal(result.storyboards.length,0);
});

test('a missing storyboard dependency leaves the original index issue and a recovery reason',async()=>{
  const {site}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
    return apiResponse({index:[],image:[]});
  },async()=>{
    throw new BiliError('分镜下载需要 yt-dlp。',{code:'MISSING_DEPENDENCY',dependency:'yt-dlp'});
  });
  const result=await site.index({video});
  assert.equal(result.available,false);
  assert.equal(result.code,'INDEX_UNAVAILABLE');
  assert.equal(result.failures[0].part,2);
  assert.deepEqual(result.failures[0].fallback,{available:false,code:'MISSING_DEPENDENCY',dependency:'yt-dlp',reason:'分镜下载需要 yt-dlp。'});
});

test('small danmaku samples return timed messages without inferring trends',async()=>{
  for (const count of [3,10]) {
    const {site}=setup(url=>{
      if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
      if (url.pathname.endsWith('/view')) return apiResponse({pages:[pages[0],{...pages[1],danmaku:count}]});
      return new Response(`<i>${Array.from({length:count},(_,i)=>`<d p="${count-i},1,25,1,1,0,x,4">Message ${i}</d>`).join('')}</i>`);
    });
    const result=await site.danmaku({video});
    assert.equal(result.fetched,count);
    assert.equal(result.messages.length,count);
    assert.equal(result.messages[0].time,1);
    assert.equal(result.text,undefined);
    assert.equal(result.sampled,undefined);
  }
});

test('aborted public-media calls stop before further requests or saving attachments',async()=>{
  const controller=new AbortController();
  const {site,requests,saved}=setup(url=>{
    assert.ok(url.pathname.endsWith('/pagelist'));
    controller.abort();
    return apiResponse(pages);
  });
  await assert.rejects(site.index({video},controller.signal),{name:'AbortError'});
  assert.equal(requests.length,1);
  assert.equal(saved.length,0);
});
