import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,utimes,access,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BiliApi,videoId,signWbi} from '../src/api.mjs';
import {retentionDays,cleanupDownloads} from '../src/storage.mjs';
import {createTools,renderResult} from '../src/tools.mjs';
import {createLogin} from '../src/login.mjs';
import {registerRpc} from '../src/rpc.mjs';
import {run} from '../src/watch.mjs';
test('cancelled child is closed before rejecting',async()=>{const controller=new AbortController();const promise=run(process.execPath,['-e','setInterval(()=>{},1000)'],{signal:controller.signal});controller.abort();await assert.rejects(promise,/取消/);});
test('subtitle track cannot redirect credentials to another domain',async()=>{const api=new BiliApi({gap:0});api.video=async()=>({bvid:'BV1xx411c7mD',parts:[{part:1,cid:1,duration:90}]});api.wbi=async()=>({subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'https://evil.com/subtitle'}]}});await assert.rejects(api.subtitles({video:'BV1xx411c7mD'}),/域名/);});
const response=d=>new Response(JSON.stringify({code:0,data:d}));
test('uploader handles length and missing fields as lossless JSON',async()=>{
  const api=new BiliApi({gap:0});
  const requests=[];
  api.wbi=async(path,params)=>{requests.push({path,params});return {list:{vlist:[{bvid:'BV1xx411c7mD',title:'投稿',author:'UP',mid:123,length:'12:20'},{title:'缺失字段'}]},page:{count:41}};};
  const result=await api.uploader({mid:'123',page:2});
  assert.deepEqual(result,JSON.parse(JSON.stringify(result)));
  assert.equal(result.items[0].duration,'12:20');
  assert.deepEqual(result.items[1],{bvid:null,title:'缺失字段',uploader:'',mid:null,duration:null,views:null,url:null});
  assert.equal(result.page,2);assert.equal(result.nextPage,3);
  assert.deepEqual(requests,[{path:'/x/space/wbi/arc/search',params:{mid:'123',pn:2,ps:20,order:'pubdate'}}]);
  assert.equal((await api.uploader({mid:'123',page:3})).nextPage,null);
});
test('comments treat absent and zero roots as top-level, preserving reply IDs',async()=>{
  const api=new BiliApi({gap:0}),requests=[];
  api.video=async()=>({aid:123});
  api.request=async(path,params)=>{requests.push({path,params});return {replies:[],page:{count:21}};};
  for(const root of [undefined,'0',0,'000']) {
    assert.deepEqual(await api.comments({video:'BV1xx411c7mD',root}),{items:[],page:1,nextPage:2});
    assert.deepEqual(requests.at(-1),{path:'/x/v2/reply',params:{type:1,oid:123,pn:1,ps:20,sort:2}});
  }
  const root='12345678901234567890';
  assert.equal((await api.comments({video:'BV1xx411c7mD',root,page:2})).nextPage,null);
  assert.deepEqual(requests.at(-1),{path:'/x/v2/reply/reply',params:{type:1,oid:123,pn:2,ps:20,sort:2,root}});
  for(const root of ['',null,'-1','abc','1'.repeat(21)]) await assert.rejects(api.comments({video:'BV1xx411c7mD',root}),/无效评论 root/);
  assert.equal(requests.length,5);
});
test('video links reject off-site and credential URLs',()=>{assert.equal(videoId('BV1xx411c7mD'),'BV1xx411c7mD');for(const url of ['https://evil.com/video/BV1xx411c7mD','https://a@www.bilibili.com/video/BV1xx411c7mD','file:///tmp/x'])assert.throws(()=>videoId(url));});
test('WBI signature deterministic and filters special characters',()=>{const images={img_url:'https://x/'+ 'a'.repeat(32)+'.png',sub_url:'https://x/'+'b'.repeat(32)+'.png'};assert.match(signWbi({x:"a!'"},images,1000),/^wts=1&x=a&w_rid=[a-f0-9]{32}$/);});
test('feed is the recommendation endpoint, never a keyword search',async()=>{const urls=[];const api=new BiliApi({gap:0,fetch:async u=>{urls.push(String(u));return String(u).includes('/nav')?response({wbi_img:{img_url:'https://x/'+'a'.repeat(32)+'.png',sub_url:'https://x/'+'b'.repeat(32)+'.png'}}):response({item:[{bvid:'BV1xx411c7mD',title:'<em>hello</em>'}]});}});assert.equal((await api.feed()).items[0].title,'hello');assert(urls[1].includes('/index/top/feed/rcmd'));});
test('risk response blocks later requests without retries',async()=>{let calls=0;const api=new BiliApi({gap:0,fetch:async()=>{calls++;return new Response('',{status:412});}});await assert.rejects(api.video({video:'BV1xx411c7mD'}),/限流/);await assert.rejects(api.video({video:'BV1xx411c7mD'}),/冷却/);assert.equal(calls,1);});
test('retention only removes expired owned inactive directories',async()=>{assert.equal(retentionDays(),7);assert.throws(()=>retentionDays({downloadRetentionDays:0}));const root=await mkdtemp(join(tmpdir(),'bili-中文 '));try{const old='watch-'+'a'.repeat(36),active='watch-'+'b'.repeat(36);for(const n of [old,active,'user']){await mkdir(join(root,n));await writeFile(join(root,n,'x'),'x');await utimes(join(root,n),new Date(0),new Date(0));}assert.equal((await cleanupDownloads(root,7,new Set([active]))).removed,1);await assert.rejects(access(join(root,old)));await access(join(root,active));await access(join(root,'user'));}finally{await rm(root,{recursive:true,force:true});}});
test('tool output has real image parts, not embedded base64',()=>{assert.deepEqual(renderResult({}, {a:1,images:[{attachmentId:'x'}]}),[{type:'text',text:'{"a":1}'},{type:'image',attachment:{attachmentId:'x'}}]);const tools=createTools({});assert.deepEqual(tools.map(t=>t.name),['bili_browse','bili_video','bili_account']);assert(tools.every(t=>t.parameters.additionalProperties===false));assert(!tools.some(t=>/send|coin|like/.test(t.name)));});
test('QR challenge public state hides key and cancellation prevents saves',async()=>{let saved=0;const credentials={readRecord:async()=>null,modifyRecord:async()=>{saved++;}};const login=createLogin(credentials,{fetch:async()=>response({url:'https://passport.bilibili.com/qr/test',qrcode_key:'secret-key'}),render:async()=> 'image'});const v=await login.action('begin');assert.equal(v.image,'image');assert(!JSON.stringify(v).includes('secret-key'));await login.action('cancel');assert.equal((await login.action('status')).status,'cancelled');assert.equal(saved,0);login.auth.dispose();});
test('RPC uses host registry and only exposes supported operations',async()=>{let registration;registerRpc({connection:{fetch:{register:r=>{registration=r;return ()=>{};}}}},{status:async()=>({configured:false})});const request=new Request('http://localhost/api/dsh-lpipe-bili',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'1',method:'dsh-lpipe-bili',payload:{method:'bili.status',payload:{}}})});assert.equal((await (await registration.fetch(request)).json()).result.value.configured,false);});


test('new tools route all existing views and keep account status read-only',async()=>{
  const calls=[];
  const collect=name=>(...args)=>{calls.push([name,...args]);return {name};};
  const host=new AbortController();
  const [browse,video,account]=createTools({
    api:{
      ...Object.fromEntries(['feed','search','uploader','related'].map(name=>[name,(args,signal)=>{
        collect(name)(args,signal);
        return {items:[{bvid:'BV1xx411c7mE',title:'test',mid:'123'}],nextPage:null};
      }])),
      ...Object.fromEntries(['video','comments','subtitles'].map(name=>[name,collect(name)])),
    },
    site:{index:collect('index'),danmaku:collect('danmaku')}, watch:collect('storyboard'),
    login:{action:collect('login')}, status:collect('status'), saveQr:value=>value, signal:host.signal,
  });
  const id='BV1xx411c7mD';
  for(const [args,expected] of [[{},'feed'],[{query:'test',page:2,limit:3},'search'],[{mid:'123',limit:3},'uploader'],[{video:id,limit:3},'related'],[{query:'test',mid:'123'},'uploader']]) {
    const result=await browse.execute(args);
    assert.equal(calls.at(-1)[0],expected);
    assert.equal(result.items.length,1);
  }
  assert.equal((await browse.execute({video:id,page:2})).items.length,0);
  await video.execute(Object.freeze({video:id,action:'',root:'',part:''}));
  assert.deepEqual(calls.at(-1).slice(0,2),['video',{video:id}]);
  for(const [action,extra,expected] of [[undefined,{},'video'],['comments',{root:'999'},'comments'],['subtitles',{from:0},'subtitles'],['storyboard',{to:10},'storyboard'],['index',{part:'all'},'index'],['danmaku',{part:2},'danmaku']]) {
    assert.equal((await video.execute({video:id,action,...extra})).name,expected);
    assert.deepEqual(calls.at(-1)[1],{video:id,...extra});
  }
  assert.equal((await account.execute({})).name,'status');
  for(const [action,expected] of [['begin','begin'],['poll','status'],['cancel','cancel']]) {
    await account.execute({action});
    assert.deepEqual(calls.at(-1),['login',expected]);
  }
  const count=calls.length;
  assert.equal((await browse.execute({video:'BV-malformed'})).code,'INVALID_VIDEO_ID');
  for (const [args,reason] of [
    [{action:'index',from:3},/only for subtitles/],
    [{action:'danmaku',part:'all'},/only for index/],
    [{action:'__proto__'},/Unknown video action/],
    [{page:2},/only for comments/],
  ]) {
    const result=await video.execute({video:id,...args});
    assert.equal(result.code,'INVALID_ARGUMENT');
    assert.match(result.reason,reason);
  }
  const execution=new AbortController();
  execution.abort();
  await assert.rejects(browse.execute({},{signal:execution.signal}),{name:'AbortError'});
  host.abort();
  await assert.rejects(video.execute({video:id}),{name:'AbortError'});
  assert.equal(calls.length,count);
});

test('subtitles infer part, clamp the window and reject a mismatched full track',async()=>{
  const bvid='BV1xx411c7mD', selected=[];
  let rows=[{from:12,to:13,content:'<i>first</i>'},{from:92,to:98,content:'outside'}];
  const api=new BiliApi({gap:0,cookie:async()=>assert.fail('public subtitles must not read cookies'),fetch:async(url,init)=>{
    assert.equal(url,'https://aisubtitle.hdslb.com/track.json');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.cookie,undefined);
    return Response.json({body:rows});
  }});
  api.video=async()=>({bvid,parts:[{part:1,cid:11,duration:900},{part:2,cid:22,duration:90}]});
  api.wbi=async(_path,{cid})=>{selected.push(cid);return {subtitle:{subtitles:[{lan:'en',subtitle_url:'https://unused.example/track'},{lan:'zh-CN',subtitle_url:'//aisubtitle.hdslb.com/track.json'}]}};};
  const video=`https://www.bilibili.com/video/${bvid}?p=2`;
  const result=await api.subtitles({video,from:10});
  assert.deepEqual([result.part,result.from,result.to,result.language],[2,10,90,'zh-CN']);
  assert.deepEqual(result.lines,[{from:12,to:13,text:'first'}]);
  assert.match(result.warning,/稀疏/);
  rows=Array.from({length:30},(_,i)=>({from:30*i,to:30*i+2,content:'line'}));
  assert.equal((await api.subtitles({video,part:1,from:10})).to,610);
  assert.deepEqual(selected,[22,11]);
  assert.equal((await api.subtitles({video,part:1,to:900})).to,900);
  await assert.rejects(api.subtitles({video,from:90}),/长于 0/);
  rows=[{from:12,to:13,content:'first'},{from:180,to:190,content:'another video'}];
  const wrong=await api.subtitles({video,to:30});
  assert.equal(wrong.available,false);
  assert.equal(wrong.subtitleEnd,190);
  assert.match(wrong.reason,/超过/);
  assert.equal(wrong.partDuration,90);
  assert.equal(wrong.lines,undefined);
});

test('sparse full tracks get one chance at a new URL, short coverage stays readable with a warning',async()=>{
  const video='BV1xx411c7mD',urls=[];
  let lookups=0;
  const api=new BiliApi({gap:0,fetch:async url=>{
    urls.push(url);
    const count=url.endsWith('/fresh') ? 10 : 1;
    return Response.json({body:Array.from({length:count},(_,i)=>({from:i*3,to:i*3+1,content:'line'}))});
  }});
  api.video=async()=>({bvid:video,parts:[{part:1,cid:11,duration:300}]});
  api.wbi=async()=>({subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'//aisubtitle.hdslb.com/'+(++lookups===2?'fresh':'old')}]}});
  const [,tool]=createTools({api});
  const result=await tool.execute({video,action:'subtitles',from:0,to:2});
  assert.equal(result.available,true);
  assert.equal(result.lines.length,1);
  assert.match(result.warning,/覆盖/);
  assert.equal(lookups,2);
  assert.deepEqual(urls,['https://aisubtitle.hdslb.com/old','https://aisubtitle.hdslb.com/fresh']);
  const wrong=await tool.execute({video,action:'subtitles'});
  assert.equal(wrong.code,'SUBTITLE_MISMATCH');
  assert.match(wrong.reason,/稀疏/);
  assert.doesNotMatch(wrong.reason,/超过/);
  assert.equal(wrong.lines,undefined);
  assert.equal(lookups,4);
  assert.equal(urls.length,3);
});

test('caption refresh is limited to one lookup and keeps language, cancellation and CDN checks',async()=>{
  const video='BV1xx411c7mD';
  for (const mode of ['still-broken','other-language','offsite','cancel']) {
    const controller=new AbortController();
    let lookups=0,downloads=0;
    const api=new BiliApi({gap:0});
    api.video=async()=>({bvid:video,parts:[{part:1,cid:11,duration:300}]});
    api.wbi=async()=>{
      assert.ok(++lookups<=2);
      const lan=lookups===2 && mode==='other-language' ? 'en' : 'zh-CN';
      const host=lookups===2 && mode==='offsite' ? 'example.org' : 'aisubtitle.hdslb.com';
      return {subtitle:{subtitles:[{lan,subtitle_url:`https://${host}/${lookups}`}]}};
    };
    api.fetch=async()=>{
      downloads++;
      if (mode==='cancel') controller.abort();
      return Response.json({body:[{from:0,to:1,content:'line'}]});
    };
    const result=api.subtitles({video},controller.signal);
    if (mode==='cancel') await assert.rejects(result,{name:'AbortError'});
    else if (mode==='offsite') await assert.rejects(result,/域名/);
    else assert.equal((await result).code,'SUBTITLE_MISMATCH');
    assert.equal(lookups,mode==='cancel'?1:2);
    assert.equal(downloads,mode==='still-broken'?2:1);
  }
});

test('QR rendering receives cancellation and a poll does not race the encoder',async()=>{
  let clock=0,requests=0,release,entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const pending=new Promise(resolve=>{release=resolve;});
  const login=createLogin({readRecord:async()=>null,modifyRecord:async()=>assert.fail('no login grant')},{
    now:()=>clock,
    fetch:async()=>{requests++;return response({url:'https://passport.bilibili.com/qr/test',qrcode_key:'secret-key'});},
    render:async(_url,signal)=>{entered(signal);return pending;},
  });
  const begin=login.action('begin');
  const signal=await started;
  clock=3000;
  assert.equal((await login.action('status')).status,'waiting');
  assert.equal(requests,1);
  await login.action('cancel');
  assert.equal(signal.aborted,true);
  release('late image');
  await assert.rejects(begin,/失效|取消/);
  assert.equal((await login.status()).login.image,undefined);
});


test('only polling a confirmed QR scan saves credentials, even with concurrent polls',async()=>{
  let clock=0,record=null,saves=0,polls=0;
  const login=createLogin({
    readRecord:async()=>record,
    modifyRecord:async(_key,update)=>{record=await update();saves++;},
  },{
    now:()=>clock,
    fetch:async(url)=>{
      const path=new URL(url).pathname;
      if(path.endsWith('/generate'))return response({url:'https://passport.bilibili.com/qr/test',qrcode_key:'secret-key'});
      if(path.endsWith('/poll')){
        polls++;
        const result=response({code:0});
        result.headers.append('set-cookie','SESSDATA=example-session-0123456789; Path=/');
        result.headers.append('set-cookie','bili_jct=0123456789abcdef0123456789abcdef; Path=/');
        return result;
      }
      assert.equal(path,'/x/web-interface/nav');
      return response({isLogin:true,mid:123,uname:'Viewer'});
    },
  });
  const account=createTools({login,status:()=>login.status(),saveQr:({image,...value})=>({...value,imageReturned:Boolean(image)})}).find(tool=>tool.name==='bili_account');
  const began=await account.execute({action:'begin'});
  assert.equal(began.imageReturned,true);
  assert.equal(began.status,'waiting');
  clock=3000;
  const idle=await account.execute({action:'status'});
  assert.equal(idle.configured,false);
  assert.equal(polls,0);
  const confirmations=await Promise.all([account.execute({action:'poll'}),account.execute({action:'poll'})]);
  assert(confirmations.every(result=>result.status==='success'&&result.account.mid==='123'));
  assert.doesNotMatch(JSON.stringify(confirmations),/example-session|secret-key/);
  assert.equal(saves,1);
  assert.equal(polls,1);
});
