import test from 'node:test';
import assert from 'node:assert/strict';
import { BiliApi } from '../src/api.mjs';
import { createSiteMedia } from '../src/site-media.mjs';

const bvid = 'BV1xx411c7mD';
const video = `https://www.bilibili.com/video/${bvid}?p=2`;
const pages = [1,2].map(page=>({cid:10+page,page,part:`Part ${page}`,duration:80}));
const apiResponse = data=>Response.json({code:0,data});
const jpeg = Buffer.from([255,216,255,217]);
const shot = (image=['//bimp.hdslb.com/sheet.jpg'])=>apiResponse({
  image, index:[0,0,16], img_x_len:2, img_y_len:2, img_x_size:480, img_y_size:270,
});

function setup(handle) {
  const requests=[], saved=[];
  let cookieReads=0;
  const api = new BiliApi({gap:0, now:()=>0, cookie:async()=>{cookieReads++;return 'test=account';}, fetch:async(input,options)=>{
    const url = new URL(input);
    requests.push({url,options});
    assert.equal(options.redirect,'error');
    assert.ok(options.signal instanceof AbortSignal);
    return handle(url,options);
  }});
  const site = createSiteMedia({api, saveImages:async items=>{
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
    await assert.rejects(site.index({video}),/域名/);
    assert.equal(requests.length,2);
  }
});

test('index requests share site cooldown with the original browsing calls',async()=>{
  const {site,api,requests,saved}=setup(url=>{
    if (url.pathname.endsWith('/pagelist')) return apiResponse(pages);
    return Response.json({code:-352});
  });
  await assert.rejects(site.index({video}),/停止请求十分钟/);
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
  assert.match(unknown.text,/0:01.*Here is a viewer comment/);
  assert.doesNotMatch(unknown.text,/10000|video_locate/);
  partCount=100;
  const known=await site.danmaku({video});
  assert.equal(known.siteCount,100);
  assert.match(known.text,/1\.0%/);
  assert(requests.every(r=>r.options.headers.cookie===undefined));
  assert.equal(cookieReads(),0);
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
