import test from 'node:test';
import assert from 'node:assert/strict';
import { BiliApi, BiliError, biliErrorResult, requireVideoPart, videoId } from '../src/api.mjs';
import { browse } from '../src/browse.mjs';
import { createTools } from '../src/tools.mjs';

const id = n => `BV${String(n).padStart(10,'0')}`;
const item = (n, title=`video ${n}`, mid=123) => ({bvid:id(n),title,mid,url:`https://www.bilibili.com/video/${id(n)}`});
const ids = result => result.items.map(row=>row.bvid);
const response = data => Response.json({code:0,data});

for (const [mode, args] of [
  ['feed', {}], ['search', {query:'Unity',page:2}], ['uploader', {mid:'123'}], ['related', {video:id(9)}],
]) {
  test(`${mode} limits output and resumes overflow without refetching`, async()=>{
    const calls = [];
    const api = {[mode]:async request=>{
      calls.push(request);
      return {items:[item(1), {bvid:'invalid'}, {bvid:null}, item(1), item(2), item(3), item(4)], nextPage:null};
    }};
    const first = await browse(api, {...args,limit:2});
    assert.deepEqual(ids(first),[id(1),id(2)]);
    assert.equal(typeof first.nextCursor,'string');
    const second = await browse(api,{cursor:first.nextCursor});
    assert.deepEqual(ids(second),[id(3),id(4)]);
    assert.equal(second.page,first.page);
    assert.equal(second.nextCursor,null);
    assert.equal(calls.length,1);
    if (mode === 'search') assert.equal(calls[0].page,2);
    if (mode === 'feed') assert.equal(calls[0].limit,20);
  });
}

test('a continued search consumes overflow then advances without gaps or duplicates', async()=>{
  const pages = [];
  const api = {search:async ({page})=>{
    pages.push(page);
    return page===1 ? {items:[item(1),item(2),item(3)],nextPage:2} : {items:[item(3),item(4),item(5)],nextPage:null};
  }};
  const first = await browse(api,{query:'Unity',limit:2});
  const second = await browse(api,{cursor:first.nextCursor});
  const third = await browse(api,{cursor:second.nextCursor});
  assert.deepEqual([ids(first),ids(second),ids(third)],[[id(1),id(2)],[id(3),id(4)],[id(5)]]);
  assert.deepEqual(pages,[1,2]);
  assert.equal(third.nextCursor,null);
});

test('query filters uploader titles in a bounded scan, with continuation for later matches', async()=>{
  const pages = [];
  const api = {uploader:async ({mid,page})=>{
    assert.equal(mid,'123');
    pages.push(page);
    return {items:[item(page,page===4?'Ｕｎｉｔｙ教程':'其他')],nextPage:page===4?null:page+1};
  }};
  const first = await browse(api,{mid:'123',query:'unity 教程',limit:2});
  assert.deepEqual(first.items,[]);
  assert.equal(first.scanLimited,true);
  assert.equal(first.nextPage,4);
  const second = await browse(api,{cursor:first.nextCursor});
  assert.deepEqual(ids(second),[id(4)]);
  assert.equal(second.nextCursor,null);
  assert.deepEqual(pages,[1,2,3,4]);
});

test('related can apply either or both selectors and can start at a requested page', async()=>{
  const api = {related:async ({video})=>{
    assert.equal(video,id(99));
    return {items:[item(99,'unity'),item(1,'unity'),item(2,'unity',456),item(3,'blender'),
      ...Array.from({length:20},(_,i)=>item(i+4,'other',999))]};
  }};
  const video = `https://www.bilibili.com/video/${id(99)}?p=2`;
  assert.deepEqual(ids(await browse(api,{video,query:'unity'})),[id(1),id(2)]);
  assert.deepEqual(ids(await browse(api,{video,mid:'123'})),[id(1),id(3)]);
  assert.deepEqual(ids(await browse(api,{video,mid:'123',query:'unity'})),[id(1)]);
  assert.deepEqual(ids(await browse(api,{video,page:2})),[id(21),id(22),id(23)]);
});

test('browse preserves successful rows when later pages get rate limited', async()=>{
  const api = {search:async ({page})=>{
    if (page===1) return {items:[item(1)],nextPage:2};
    throw new BiliError('B 站限流。',{code:'RATE_LIMITED',retryAfterSeconds:600});
  }};
  const result = await browse(api,{query:'Unity',limit:2});
  assert.deepEqual(ids(result),[id(1)]);
  assert.equal(result.partial,true);
  assert.equal(result.unavailable.code,'RATE_LIMITED');
  assert.equal(result.unavailable.retryAfterSeconds,600);
  assert.equal(result.nextPage,2);
  assert.equal(typeof result.nextCursor,'string');
});

test('info reports the requested part, can override a URL selector, and retains the parts', async()=>{
  const api = new BiliApi({gap:0,fetch:async()=>response({title:'video',aid:123,videos:2,pages:[
    {page:1,cid:10,part:'First',duration:20},{page:2,cid:20,part:'Second',duration:42},
  ]})});
  const video = `https://www.bilibili.com/video/${id(1)}?p=2`;
  const info = await api.video({video});
  assert.equal(info.bvid,id(1));
  assert.deepEqual(info.selectedPart,{part:2,cid:20,title:'Second',duration:42});
  assert.equal(info.parts.length,2);
  assert.equal((await api.video({video,part:1})).selectedPart.part,1);
  assert.equal((await api.video({video:id(1)})).selectedPart,undefined);
  await assert.rejects(api.video({video,part:3}),error=>{
    assert.deepEqual(biliErrorResult(error),{available:false,code:'PART_NOT_FOUND',reason:error.message,part:3,availableParts:[1,2],totalParts:2});
    return true;
  });
  assert.deepEqual(requireVideoPart({parts:[{page:1,part:'Title'}]},1),{page:1,part:'Title'});
});

test('the BV parser and API distinguish malformed IDs from unavailable videos', async()=>{
  const api = new BiliApi({gap:0,fetch:async()=>Response.json({code:-404,message:'untrusted upstream text'})});
  assert.throws(()=>videoId('BV1notexist'),{code:'INVALID_VIDEO_ID',message:/video.*格式/});
  await assert.rejects(api.video({video:'BV1notexist0'}),error=>{
    assert.equal(error.code,'VIDEO_NOT_FOUND');
    assert.equal(error.details.apiCode,-404);
    assert.doesNotMatch(error.message,/untrusted upstream text/);
    return true;
  });
});

test('requests classify expected remote errors and preserve caller cancellation', async()=>{
  for (const [fetch,code] of [
    [async()=>{throw new TypeError('fetch failed');},'NETWORK_ERROR'],
    [async()=>{throw new DOMException('timed out','TimeoutError');},'TIMEOUT'],
    [async()=>new Response('<html>'),'UPSTREAM_RESPONSE'],
    [async()=>Response.json({code:-101}),'LOGIN_REQUIRED'],
    [async()=>Response.json({code:62002}),'NOT_AVAILABLE'],
    [async()=>new Response('',{status:503}),'UPSTREAM_ERROR'],
  ]) {
    const api = new BiliApi({gap:0,fetch});
    await assert.rejects(api.video({video:id(1)}),{code});
  }
  const unexpected = new Error('fixture failed');
  const broken = new BiliApi({gap:0,fetch:async()=>{throw unexpected;}});
  await assert.rejects(broken.video({video:id(1)}),error=>error===unexpected && biliErrorResult(error)===undefined);
  const controller = new AbortController();
  const api = new BiliApi({gap:0,fetch:async()=>{
    controller.abort();
    throw new TypeError('fetch aborted');
  }});
  await assert.rejects(api.video({video:id(1)},controller.signal),error=>{
    assert.equal(error.name,'AbortError');
    assert.equal(biliErrorResult(error),undefined);
    return true;
  });
});

test('guest nav can supply WBI keys for a public search without login', async()=>{
  const urls = [];
  const api = new BiliApi({gap:0,fetch:async input=>{
    const url = new URL(input);
    urls.push(url);
    if (url.pathname.endsWith('/nav')) return Response.json({code:-101,data:{wbi_img:{
      img_url:`https://bimp.hdslb.com/${'a'.repeat(32)}.png`,sub_url:`https://bimp.hdslb.com/${'b'.repeat(32)}.png`,
    }}});
    return response({result:[item(1)],numPages:1});
  }});
  assert.deepEqual(ids(await browse(api,{query:'Unity',limit:1})),[id(1)]);
  assert.equal(urls.length,2);
  assert.match(urls[1].searchParams.get('w_rid'),/^[a-f0-9]{32}$/);
});

test('the normal agent entry point produces browse results and structured video failures', async()=>{
  const api = new BiliApi({gap:0,fetch:async input=>{
    assert.ok(new URL(input).pathname.endsWith('/view'));
    return Response.json({code:-404});
  }});
  api.search = async ()=>({items:[item(1),item(2)],nextPage:null});
  const [browseTool, videoTool] = createTools({api});
  const first = await browseTool.execute({query:'Unity',limit:1});
  assert.deepEqual(ids(first),[id(1)]);
  const second = await browseTool.execute({cursor:first.nextCursor});
  assert.deepEqual(ids(second),[id(2)]);
  assert.equal((await videoTool.execute({video:'BV1notexist0'})).code,'VIDEO_NOT_FOUND');
  assert.equal((await videoTool.execute({video:'BV1notexist'})).code,'INVALID_VIDEO_ID');
});

test('raw public requests share cooldown, enforce byte bounds, and forward only permitted headers', async()=>{
  let calls = 0;
  const api = new BiliApi({gap:0,now:()=>0,fetch:async (_url,options)=>{
    calls++;
    assert.equal(options.headers.cookie,undefined);
    if (calls===1) {
      assert.equal(options.headers['user-agent'],'test-agent');
      assert.equal(options.headers.accept,'image/*');
      return new Response('four');
    }
    return new Response('',{status:429});
  }});
  const url = new URL('https://bimp.hdslb.com/sheet.jpg');
  await assert.rejects(api.publicResponse(url,{headers:{'User-Agent':'test-agent',Accept:'image/*',Cookie:'discard'},maxBytes:3}),{code:'RESPONSE_LIMIT'});
  await assert.rejects(api.publicResponse(url),{code:'RATE_LIMITED'});
  await assert.rejects(api.video({video:id(1)}),error=>error.code==='RATE_LIMITED' && error.details.retryAfterSeconds===600);
  assert.equal(calls,2);
});
