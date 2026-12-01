import { BiliError, biliErrorResult } from './api.mjs';
import { browse } from './browse.mjs';

const video = {type:'string', description:'BV ID or Bilibili video URL.'};
const page = {type:'integer', minimum:1, maximum:10000};
const seconds = {type:'number', minimum:0};
const videoActions = ['info', 'comments', 'subtitles', 'storyboard', 'index', 'danmaku'];

export function renderResult(_args, value) {
  const {images=[], ...text} = value;
  return [{type:'text',text:JSON.stringify(text)}, ...images.map(attachment=>({type:'image',attachment}))];
}

function videoView(handlers, args, signal) {
  const {action='info', ...fields} = args;
  const handler = handlers[action];
  if (!Object.hasOwn(handlers, action)) throw new BiliError('Unknown video action.', {code:'INVALID_ARGUMENT'});
  const {page, root, part, from, to} = fields;
  if ((page!==undefined || root!==undefined) && action!=='comments') {
    throw new BiliError('page and root are only for comments.', {code:'INVALID_ARGUMENT'});
  }
  const hasRange = action==='subtitles' || action==='storyboard';
  if ((from!==undefined || to!==undefined) && !hasRange) {
    throw new BiliError('from and to are only for subtitles or storyboard.', {code:'INVALID_ARGUMENT'});
  }
  if (part==='all' && action!=='index') throw new BiliError('part can be all only for index.', {code:'INVALID_ARGUMENT'});
  if (part!==undefined && action==='comments') throw new BiliError('Comments apply to the whole video.', {code:'INVALID_ARGUMENT'});
  return handler(fields, signal);
}

export function createTools({api, watch, site, login, status, saveQr, signal:hostSignal}) {
  const tool = (name, description, properties, required, call) => ({
    name, description,
    parameters:{type:'object', additionalProperties:false, properties, required},
    output:{schema:{type:'object', additionalProperties:true}, render:renderResult},
    async execute(args={}, execution) {
      const signals = [hostSignal, execution?.signal].filter(Boolean);
      const signal = signals.length ? AbortSignal.any(signals) : undefined;
      signal?.throwIfAborted();
      try {
        const input = { ...args };
        for (const [key, field] of Object.entries(properties)) {
          if (input[key] === '' && !required.includes(key) && (field.type === 'string' || field.anyOf?.some(option => option.type === 'string'))) delete input[key];
        }
        const result = await call(input, signal);
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        const unavailable = biliErrorResult(error);
        if (unavailable) return unavailable;
        throw error;
      }
    },
  });
  return [
    tool('bili_browse', 'Find Bilibili videos by keyword, uploader, or related video. Combine selectors to narrow the results. Omit all selectors for homepage recommendations.', {
      query:{type:'string', minLength:1, maxLength:200, description:'Search keywords.'},
      mid:{type:'string', pattern:'^[1-9][0-9]{0,19}$', description:'Uploader ID.'},
      video:{...video, description:'BV ID or Bilibili video URL to find related videos for.'},
      page:{...page, description:'Starting results page. Defaults to 1.'},
      limit:{type:'integer', minimum:1, maximum:30, description:'Maximum number of videos to return. Defaults to 12 for homepage recommendations or 20 otherwise.'},
      cursor:{type:'string', minLength:1, maxLength:128, description:'`nextCursor` from the previous result. Use alone or with `limit`.'},
    }, [], (args,signal)=>browse(api,args,signal)),
    tool('bili_video', '`info` returns video details and parts. `comments` reads the comment section. `subtitles` reads site captions. `storyboard` returns sampled frames and available site captions from a time range. `index` maps site thumbnails to timestamps, with sampled frames if the timeline is unavailable. `danmaku` reads or summarizes timed viewer messages.', {
      video,
      action:{type:'string', enum:videoActions, description:'Video view. Defaults to `info`.'},
      page:{...page, description:'Comment or reply page. Defaults to 1.'},
      root:{type:'string', pattern:'^[0-9]{1,20}$', description:'Parent comment ID for replies. Omit or use `0` for top comments.'},
      part:{anyOf:[{type:'integer', minimum:1, maximum:200}, {type:'string', enum:['all']}], description:"Video part. Defaults to the URL's `p` value or 1, except `info` lists all parts when none is selected. Use `all` to index every part."},
      from:{...seconds, description:'Start time in seconds for subtitles or storyboard. Defaults to 0.'},
      to:{...seconds, description:'End time in seconds for subtitles or storyboard. Defaults to 600 seconds after `from` for subtitles or 180 for storyboard, capped at the end of the part. Storyboards cover up to 600 seconds per call.'},
    }, ['video'], (args,signal)=>videoView({
      info:(fields,s)=>api.video(fields,s), comments:(fields,s)=>api.comments(fields,s),
      subtitles:(fields,s)=>api.subtitles(fields,s), storyboard:watch,
      index:(fields,s)=>site.index(fields,s), danmaku:(fields,s)=>site.danmaku(fields,s),
    },args,signal)),
    tool('bili_account', '`status` shows login status, video-processing prerequisites, and download retention. `begin` returns a login QR code. `poll` checks scan progress and saves the confirmed login. `cancel` ends a pending login.', {
      action:{type:'string', enum:['status','begin','poll','cancel'], description:'Account operation. Defaults to `status`.'},
    }, [], async ({action='status'})=>{
      if (action==='status') return status();
      if (!['begin','poll','cancel'].includes(action)) throw Error('Unknown account operation.');
      return saveQr(await login.action(action==='poll'?'status':action));
    }),
  ];
}
