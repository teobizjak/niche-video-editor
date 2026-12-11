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
  const end = start + length;
  const visible = (a, b) => b > start && a < end;

  // Memes: cover the clip box (or sit on it see-through), under the captions.
  const memes = project.inserts.filter((i) => i.kind === 'meme' && visible(i.at, i.at + i.duration));
  const audioInputs = []; // { index, ins }
  memes.forEach((m, i) => {
    const from = Math.max(m.at, start);
    const skip = from - m.at; // part of the meme cut off by the trim
    const dur = m.at + m.duration - from;
    if (m.media === 'image') {
      inputs.push('-loop', '1', '-framerate', String(OUTPUT.fps), '-t', f3(dur), '-i', m.path);
    } else {
      inputs.push('-ss', f3(m.offset + skip), '-t', f3(dur), '-i', m.path);
    }
    const chain = [
      `fps=${OUTPUT.fps}`,
      `scale=${box.w}:${box.h}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${box.w}:${box.h}`,
      'setsar=1',
    ];
    if (m.bw) chain.push('hue=s=0');
    chain.push('format=yuva420p');
    if (m.mode === 'overlay' || m.opacity < 1) chain.push(`colorchannelmixer=aa=${m.opacity.toFixed(3)}`);
    chain.push(`setpts=PTS-STARTPTS+${f3(t(from))}/TB`);
    graph.push(`[${inputIndex}:v]${chain.join(',')}[m${i}]`);
    const en = `between(t,${f3(t(from))},${f3(t(from) + dur - 0.001)})`;
    graph.push(`[${last}][m${i}]overlay=${box.x}:${box.y}:eof_action=pass:enable='${en}'[mv${i}]`);
    last = `mv${i}`;
    if (m.hasAudio && m.media !== 'image' && m.volume > 0) audioInputs.push({ index: inputIndex, ins: m, from });
    inputIndex += 1;
  });

  overlays.captions.forEach((cap, i) => {
    if (!visible(cap.start, cap.end)) return;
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

  // Sounds: separate audio inputs.
  for (const snd of project.inserts) {
    if (snd.kind !== 'sound' || snd.volume <= 0 || !visible(snd.at, snd.at + snd.duration)) continue;
    const from = Math.max(snd.at, start);
    const dur = snd.at + snd.duration - from;
    inputs.push('-ss', f3(snd.offset + (from - snd.at)), '-t', f3(dur), '-i', snd.path);
    audioInputs.push({ index: inputIndex, ins: snd, from });
    inputIndex += 1;
  }

  // Audio mix: silence bed + clip audio (muted under loud memes) + memes + sounds.
  const mix = ['[sil]'];
  graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f3(length)}[sil]`);
  if (project.clip.hasAudio) {
    const chain = ['aresample=48000', 'aformat=channel_layouts=stereo'];
    for (const ins of project.inserts) {
      if (!ins.muteClip || !visible(ins.at, ins.at + ins.duration)) continue;
      chain.push(`volume=0:enable='between(t,${f3(t(Math.max(ins.at, start)))},${f3(t(ins.at + ins.duration))})'`);
    }
    graph.push(`[0:a]${chain.join(',')}[aclip]`);
    mix.push('[aclip]');
  }
  audioInputs.forEach(({ index, ins, from }, i) => {
    const delay = Math.round(t(from) * 1000);
    graph.push(
      `[${index}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${ins.volume.toFixed(3)},adelay=${delay}:all=1[ax${i}]`,
    );
    mix.push(`[ax${i}]`);
  });
  graph.push(`${mix.join('')}amix=inputs=${mix.length}:duration=first:normalize=0,alimiter=limit=0.97[aout]`);

  return [
    '-y', '-hide_banner', '-nostats', '-progress', 'pipe:1',
    ...inputs,
    '-filter_complex', graph.join(';'),
    '-map', '[vout]', '-map', '[aout]',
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
  // Always re-probe: the file on disk is the truth (e.g. whether it has sound).
  Object.assign(project.clip, await probe(project.clip.path));
  for (const ins of project.inserts) {
    try {
      await fs.access(ins.path);
    } catch {
      throw new Error(`Missing ${ins.kind} file "${ins.name || ins.path}". Was it deleted from the library?`);
    }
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
