import { parentPort, workerData } from 'node:worker_threads';
import { runStoryboard, formatManifest } from './vendor/storyboard/lib/pipeline.js';

try {
  const {maxSheets=4,...request} = workerData;
  const result = await runStoryboard({...request,cache:false,transcript:'off',maxSheets,maxFrames:96});
  const duration = result.info.duration;
  const {from} = result.window;
  // The sampler uses a minimum 0.2s window, even for a shorter media file.
  const to = Math.min(result.window.to,duration);
  const window = {from,to,duration:to-from};
  const cells = result.sheets.flatMap(sheet=>sheet.cells);
  const timestamps = cells.map(cell=>cell.t_frame).filter(time=>time>=from && time<=to).sort((a,b)=>a-b);
  const edges = [from,...timestamps,to];
  let gap = {from,to:from};
  for (let i=1; i<edges.length; i++) {
    if (edges[i]-edges[i-1]>gap.to-gap.from) gap={from:edges[i-1],to:edges[i]};
  }
  // Some fallback frames precede a short tail. Keep those images and report only in-window coverage.
  const coverage = `coverage: ${timestamps.length} of ${cells.length} frames inside ${from.toFixed(3)}–${to.toFixed(3)}s`
    + ` · largest unsampled gap ${(gap.to-gap.from).toFixed(3)}s at ${gap.from.toFixed(3)}–${gap.to.toFixed(3)}s`;
  const manifest = formatManifest({...result,window,transcript:undefined})
    .split('\n')
    .filter(line=>!line.includes('→') && !line.includes('video_zoom') && !line.includes('per-cell times')
      && !line.startsWith('segment ') && !line.includes('video_storyboard'))
    .map(line=>line.startsWith('coverage:') ? coverage : line)
    .join('\n');
  parentPort.postMessage({
    manifest:manifest.replace(/ path="[^"\n]*"/,''),
    images:result.sheets.map(s=>({png:s.png,width:s.width,height:s.height})),
    frames:cells.length,
    window,
    duration,
  });
} catch {
  parentPort.postMessage({code:'STORYBOARD_FAILED',error:'分镜生成失败，下载的视频可能无法解码。'});
}
