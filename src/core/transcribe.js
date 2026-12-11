// Speech to text on the user's own computer with Whisper (transformers.js).
// No audio leaves the machine. Returns word-level timings in SOURCE seconds.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ffmpegPath } from './ffmpeg.js';

export const WHISPER_MODEL = 'Xenova/whisper-base.en';
export const WHISPER_DTYPE = { encoder_model: 'fp32', decoder_model_merged: 'q8' };
export const MODEL_FILES = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/encoder_model.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
];
export const OPTIONAL_MODEL_FILES = ['special_tokens_map.json', 'added_tokens.json', 'normalizer.json', 'vocab.json', 'merges.txt'];

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEV_MODELS_DIR = path.resolve(here, '../../models');

// 16 kHz mono float samples, which is what Whisper wants.
export function extractAudio(file, start, end) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-ss', String(start)];
    if (end > start) args.push('-t', String(end - start));
    args.push('-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1');
    const child = spawn(ffmpegPath(), args, { windowsHide: true });
    const chunks = [];
    let err = '';
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Could not read the audio: ${err.slice(-500)}`));
      const buf = Buffer.concat(chunks);
      const copy = new Float32Array(buf.length / 4);
      Buffer.from(copy.buffer).set(buf.subarray(0, copy.length * 4));
      resolve(copy);
    });
  });
}

let asrPromise = null;
async function getRecognizer({ modelsDir, cacheDir, onProgress }) {
  if (!asrPromise) {
    asrPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.localModelPath = modelsDir || DEV_MODELS_DIR;
      env.allowLocalModels = true;
      env.allowRemoteModels = true; // first run without a bundled model downloads it once
      if (cacheDir) env.cacheDir = cacheDir;
      return pipeline('automatic-speech-recognition', WHISPER_MODEL, {
        dtype: WHISPER_DTYPE,
        device: 'cpu',
        progress_callback: (p) => {
          if (onProgress && p.status === 'progress' && p.total) {
            onProgress({ stage: 'download', progress: p.loaded / p.total, file: p.file });
          }
        },
      });
    })();
    asrPromise.catch(() => {
      asrPromise = null;
    });
  }
  return asrPromise;
}

// Whisper words look like " Hello" / " students!" -> trim and drop empties.
export function cleanWords(chunks, offset) {
  const words = [];
  for (const c of chunks || []) {
    const text = String(c.text || '').trim();
    if (!text) continue;
    let [s, e] = c.timestamp || [];
    if (!Number.isFinite(s)) continue;
    if (!Number.isFinite(e) || e < s) e = s + 0.3;
    words.push({ text, start: +(s + offset).toFixed(2), end: +(e + offset).toFixed(2) });
  }
  return words;
}

export async function transcribe(file, { start = 0, end = 0, modelsDir, cacheDir, onProgress } = {}) {
  if (onProgress) onProgress({ stage: 'audio' });
  const audio = await extractAudio(file, start, end);
  if (audio.length < 1600) return { words: [], text: '' };
  if (onProgress) onProgress({ stage: 'model' });
  let asr;
  try {
    asr = await getRecognizer({ modelsDir, cacheDir, onProgress });
  } catch (err) {
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(err.message)) {
      throw new Error('The speech model is missing and could not be downloaded. Check the internet connection and try again.');
    }
    throw err;
  }
  if (onProgress) onProgress({ stage: 'transcribe' });
  const out = await asr(audio, { return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5 });
  const words = cleanWords(out.chunks, start);
  return { words, text: (out.text || '').trim() };
}
