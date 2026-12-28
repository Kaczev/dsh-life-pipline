// Adapted from dsh-im #661 (MIT). Keep codec work off the Host event loop.
import { parentPort, workerData } from 'node:worker_threads';
import { parseWavFallback, pcmToWav } from '@tencent-connect/qqbot-nodejs/protocol';
import { encode } from 'silk-wasm';

const RATE = 24_000;

// A compressed MP3 can represent hours of audio; stop before expanding it all.
async function decodeMp3(bytes, maxSeconds) {
  const { MPEGDecoder } = await import('mpg123-decoder');
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    let rate;
    let samples = 0;
    const chunks = [];
    const chunkSize = 16_384;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const { channelData, samplesDecoded, sampleRate, errors } = decoder.decode(bytes.subarray(offset, offset + chunkSize));
      if (errors.length) return { reason: 'decode' };
      if (!samplesDecoded) continue;
      rate ??= sampleRate;
      if (rate !== sampleRate || rate < 8_000 || rate > 48_000) return { reason: 'decode' };
      samples += samplesDecoded;
      if (samples > maxSeconds * rate) return { reason: 'duration' };
      const [left, right = left] = channelData;
      const mono = Buffer.allocUnsafe(samplesDecoded * 2);
      for (let i = 0; i < samplesDecoded; i++) {
        const sample = (left[i] + right[i]) / 2;
        mono.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), i * 2);
      }
      chunks.push(mono);
    }
    if (!samples) return { reason: 'decode' };
    return { pcm: parseWavFallback(pcmToWav(Buffer.concat(chunks), rate)) };
  } finally {
    decoder.free();
  }
}

async function convert({ bytes, format, maxSeconds }) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pcm = buffer;
  if (format === 'wav') {
    // Validate the header before the SDK allocates a resampled output buffer.
    if (buffer.length < 44 || !buffer.readUInt16LE(22) || buffer.readUInt32LE(24) < 8_000
      || buffer.readUInt32LE(24) > 192_000) return { reason: 'decode' };
    pcm = parseWavFallback(buffer);
  } else if (format === 'mp3') {
    const decoded = await decodeMp3(buffer, maxSeconds);
    if (decoded.reason) return decoded;
    pcm = decoded.pcm;
  }
  if (!pcm?.length || pcm.length % 2) return { reason: 'decode' };
  if (pcm.length > maxSeconds * RATE * 2) return { reason: 'duration' };
  return { bytes: (await encode(pcm, RATE)).data };
}

parentPort.postMessage(await convert(workerData));
