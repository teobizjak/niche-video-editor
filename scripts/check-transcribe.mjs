// CI check: transcribe a spoken test file and make sure the words come back
// with timings. Usage: node scripts/check-transcribe.mjs speech.wav "expected words"
import { transcribe } from '../src/core/transcribe.js';

const [file, expected] = process.argv.slice(2);
const t0 = Date.now();
const { words, text } = await transcribe(file, {});
console.log(`Took ${((Date.now() - t0) / 1000).toFixed(1)}s: "${text}"`);
console.log(words.slice(0, 8));
const said = words.map((w) => w.text.toLowerCase().replace(/[^a-z]/g, '')).join(' ');
const missing = expected.toLowerCase().split(' ').filter((w) => !said.includes(w));
if (!words.length || missing.length > 1) {
  console.error(`Missing words: ${missing.join(', ')}`);
  process.exit(1);
}
if (!words.every((w, i) => w.end >= w.start && (i === 0 || w.start >= words[i - 1].start))) {
  console.error('Word timings are not in order');
  process.exit(1);
}
console.log('Transcription OK');
