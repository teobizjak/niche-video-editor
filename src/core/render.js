// Exporter: draws the overlays with @napi-rs/canvas (same code as the
// preview), then lets ffmpeg put the clip, overlays and effects together.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { OUTPUT, normalizeProject, trimRange } from './project.js';
import {
  FONT_FAMILY,
  collectEmoji,
  computeLayout,
  drawBase,
  layoutCaption,
  drawCaption,
  layoutWatermark,
  drawWatermark,
} from './draw.js';
import { ffmpegPath, probe, run } from './ffmpeg.js';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.resolve(here, '../../assets');

let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  GlobalFonts.registerFromPath(path.join(ASSETS, 'fonts/Montserrat_800ExtraBold.ttf'), FONT_FAMILY);
  GlobalFonts.registerFromPath(path.join(ASSETS, 'fonts/Montserrat_700Bold.ttf'), FONT_FAMILY);
  fontsReady = true;
}

function emojiDir() {
  return path.dirname(require.resolve('@twemoji/svg/1f480.svg'));
}

async function loadEmoji(names) {
  const dir = emojiDir();
  const map = new Map();
  await Promise.all(
    names.map(async (name) => {
      try {
        map.set(name, await loadImage(await fs.readFile(path.join(dir, `${name}.svg`))));
      } catch {
        // Unknown emoji: drawLines falls back to plain text.
      }
    }),
  );
  return map;
}

// Draws every overlay image and returns the layout + files.
export async function buildOverlays(project, dir) {
  ensureFonts();
  const emoji = await loadEmoji(collectEmoji(project));
  const base = createCanvas(OUTPUT.width, OUTPUT.height);
  const ctx = base.getContext('2d');
  const layout = computeLayout(ctx, project);
  drawBase(ctx, project, layout, emoji);
  const basePath = path.join(dir, 'base.png');
  await fs.writeFile(basePath, await base.encode('png'));

  const captions = [];
  for (const [i, cap] of project.captions.entries()) {
    if (!cap.text.trim()) continue;
    const meas = layoutCaption(ctx, project, layout, cap.text);
    const c = createCanvas(meas.box.w, meas.box.h);
    drawCaption(c.getContext('2d'), meas, 0, 0, emoji);
    const file = path.join(dir, `cap_${i}.png`);
    await fs.writeFile(file, await c.encode('png'));
    captions.push({ file, box: meas.box, start: cap.start, end: cap.end });
  }

  let watermark = null;
  if (project.watermark.enabled && project.watermark.text.trim()) {
    const wm = layoutWatermark(ctx, project, layout);
    const c = createCanvas(wm.box.w, wm.box.h);
    drawWatermark(c.getContext('2d'), project, wm, 0, 0);
    const file = path.join(dir, 'watermark.png');
    await fs.writeFile(file, await c.encode('png'));
    watermark = { file, box: wm.box };
  }
  return { layout, basePath, captions, watermark };
}

const f3 = (n) => Math.max(0, n).toFixed(3);
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// Builds the ffmpeg arguments. Exported so tests can check the graph.
export function buildFfmpegArgs(project, overlays, outFile) {
  const { start, length } = trimRange(project);
  const { layout } = overlays;
  const box = layout.clipBox;
  const { crop } = layout;
  const sw = project.clip.width;
  const sh = project.clip.height;
  const scaledW = even(Math.max(box.w, sw * crop.scale));
  const scaledH = even(Math.max(box.h, sh * crop.scale));
  const cropX = Math.round(Math.min(Math.max(0, crop.sx * crop.scale), scaledW - box.w));
  const cropY = Math.round(Math.min(Math.max(0, crop.sy * crop.scale), scaledH - box.h));
  const t = (src) => src - start; // source time -> output time

  const inputs = ['-ss', f3(start), '-t', f3(length), '-i', project.clip.path, '-i', overlays.basePath];
  const graph = [];
  graph.push(`color=c=black:s=${OUTPUT.width}x${OUTPUT.height}:r=${OUTPUT.fps}:d=${f3(length)}[bg]`);
  graph.push(`[bg][1:v]overlay=0:0:format=auto[b0]`);

  const clipChain = [
    `fps=${OUTPUT.fps}`,
    `scale=${scaledW}:${scaledH}:flags=lanczos`,
    `crop=${box.w}:${box.h}:${cropX}:${cropY}`,
    'setsar=1',
  ];
  for (const fx of project.effects) {
    if (fx.type !== 'bw' || fx.end <= start || fx.start >= start + length) continue;
    const en = `between(t,${f3(t(fx.start))},${f3(t(fx.end))})`;
    clipChain.push(`hue=s=0:enable='${en}'`);
    if (fx.darken > 0) {
      clipChain.push(`eq=brightness=${(-fx.darken * 0.6).toFixed(3)}:contrast=${(1 + fx.darken * 0.4).toFixed(3)}:enable='${en}'`);
    }
  }
  graph.push(`[0:v]${clipChain.join(',')}[clip]`);
  graph.push(`[b0][clip]overlay=${box.x}:${box.y}:eof_action=repeat[v0]`);

  let last = 'v0';
  let inputIndex = 2;
  overlays.captions.forEach((cap, i) => {
    if (cap.end <= start || cap.start >= start + length) return;
    inputs.push('-i', cap.file);
    const en = `between(t,${f3(t(cap.start))},${f3(t(cap.end) - 0.001)})`;
    const next = `c${i}`;
    graph.push(`[${last}][${inputIndex}:v]overlay=${cap.box.x}:${cap.box.y}:enable='${en}'[${next}]`);
    last = next;
    inputIndex += 1;
  });
  if (overlays.watermark) {
    inputs.push('-i', overlays.watermark.file);
    graph.push(`[${last}][${inputIndex}:v]overlay=${overlays.watermark.box.x}:${overlays.watermark.box.y}[wm]`);
    last = 'wm';
    inputIndex += 1;
  }
  graph.push(`[${last}]format=yuv420p[vout]`);

  return [
    '-y', '-hide_banner', '-nostats', '-progress', 'pipe:1',
    ...inputs,
    '-filter_complex', graph.join(';'),
    '-map', '[vout]', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(OUTPUT.fps),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', f3(length),
    '-movflags', '+faststart',
    outFile,
  ];
}

// Renders a project to an mp4. onProgress gets 0..1.
export async function renderProject(rawProject, outFile, { onProgress, signal } = {}) {
  const project = normalizeProject(rawProject);
  if (!project.clip.path) throw new Error('No clip loaded.');
  if (!project.clip.width || !project.clip.duration) {
    Object.assign(project.clip, await probe(project.clip.path));
  }
  const { length } = trimRange(project);
  if (length <= 0) throw new Error('The trimmed clip is empty. Check the trim start and end.');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-'));
  try {
    const overlays = await buildOverlays(project, dir);
    const args = buildFfmpegArgs(project, overlays, outFile);
    await run(ffmpegPath(), args, {
      signal,
      onStdout: (s) => {
        const m = s.match(/out_time_us=(\d+)/g);
        if (m && onProgress) {
          const us = Number(m[m.length - 1].split('=')[1]);
          onProgress(Math.min(1, us / 1e6 / length));
        }
      },
    });
    if (onProgress) onProgress(1);
    return outFile;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
