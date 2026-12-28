// Adapted from dsh-im #661 (MIT) for explicit, per-send voice delivery.
import { execFile } from 'node:child_process';
import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { detectFfmpeg, getMaxUploadSize, MediaFileType } from '@tencent-connect/qqbot-nodejs/protocol';

const MAX_BYTES = getMaxUploadSize(MediaFileType.VOICE);
const MAX_SECONDS = 60;
const SILK_HEADER = Buffer.from('\x02#!SILK_V3');
const DEMUXERS = new Map([
  ['.wav', 'wav'], ['.mp3', 'mp3'], ['.amr', 'amr'], ['.ogg', 'ogg'], ['.opus', 'ogg'],
  ['.m4a', 'mov'], ['.aac', 'aac'], ['.flac', 'flac'],
]);

// Tencent SILK stores one 20 ms packet after each little-endian length.
function nativeSilk(bytes) {
  if (!bytes.subarray(0, SILK_HEADER.length).equals(SILK_HEADER)) return { reason: 'invalid-silk' };
  let offset = SILK_HEADER.length;
  let frames = 0;
  while (offset + 2 <= bytes.length) {
    const size = bytes.readInt16LE(offset);
    if (size < 1 || offset + 2 + size > bytes.length) return { reason: 'invalid-silk' };
    offset += 2 + size;
    if (++frames > MAX_SECONDS * 50) return { reason: 'duration' };
  }
  return frames && offset === bytes.length ? { buffer: bytes } : { reason: 'invalid-silk' };
}

// Only read the caller's snapshot. Decode one packet past the limit to catch
// overlong input, never send a silently truncated voice.
function decodeWithFfmpeg(command, format, bytes, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, [
      '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'pipe',
      '-f', format, '-i', 'pipe:0', '-map', '0:a:0', '-t', String(MAX_SECONDS + 0.02),
      '-ar', '24000', '-ac', '1', '-f', 's16le', 'pipe:1',
    ], {
      encoding: 'buffer', windowsHide: true, signal, killSignal: 'SIGKILL',
      maxBuffer: (MAX_SECONDS + 1) * 48_000,
    }, (error, pcm) => error ? reject(error) : resolve(pcm));
    child.stdin?.on('error', (error) => { if (error.code !== 'EPIPE') reject(error); });
    child.stdin?.end(bytes);
  });
}

export function waitForVoice(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function prepareQqVoice({ bytes, fileName }, { signal = AbortSignal.timeout(20_000), getFfmpeg = detectFfmpeg } = {}) {
  signal.throwIfAborted();
  if (!bytes?.length || bytes.length > MAX_BYTES) return { reason: 'size' };
  const ext = extname(fileName ?? '').toLowerCase();
  if (ext === '.silk') return nativeSilk(bytes);
  const format = DEMUXERS.get(ext);
  if (!format) return { reason: 'format' };
  const ffmpeg = await waitForVoice(Promise.resolve(getFfmpeg()), signal);
  signal.throwIfAborted();
  if (!ffmpeg && format !== 'wav' && format !== 'mp3') return { reason: 'no-decoder' };
  const input = ffmpeg ? await decodeWithFfmpeg(ffmpeg, format, bytes, signal) : bytes;
  if (ffmpeg && input.length > MAX_SECONDS * 48_000) return { reason: 'duration' };
  signal.throwIfAborted();
  const worker = new Worker(new URL('./voice-worker.mjs', import.meta.url), {
    workerData: { bytes: input, format: ffmpeg ? 'pcm' : format, maxSeconds: MAX_SECONDS }, execArgv: [],
  });
  try {
    const result = await waitForVoice(new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('QQ voice encoder stopped')));
    }), signal);
    return result.reason ? result : nativeSilk(Buffer.from(result.bytes));
  } finally {
    await worker.terminate();
  }
}
