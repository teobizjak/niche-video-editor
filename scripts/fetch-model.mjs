// Downloads the Whisper model into ./models so it ships inside the app.
// Run once: node scripts/fetch-model.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import { WHISPER_MODEL, MODEL_FILES, OPTIONAL_MODEL_FILES, DEV_MODELS_DIR } from '../src/core/transcribe.js';

const base = `https://huggingface.co/${WHISPER_MODEL}/resolve/main/`;
const dir = path.join(DEV_MODELS_DIR, WHISPER_MODEL);

async function get(file, optional) {
  const dest = path.join(dir, file);
  try {
    await fs.access(dest);
    console.log(`have ${file}`);
    return;
  } catch {}
  const res = await fetch(base + file);
  if (!res.ok) {
    if (optional) return console.log(`skip ${file} (${res.status})`);
    throw new Error(`${file}: HTTP ${res.status}`);
  }
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
  console.log(`got ${file}`);
}

for (const f of MODEL_FILES) await get(f, false);
for (const f of OPTIONAL_MODEL_FILES) await get(f, true);
console.log(`Model ready in ${dir}`);
