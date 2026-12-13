// Exporter: draws the overlays with @napi-rs/canvas (same code as the
// preview), then lets ffmpeg put the clip, overlays and effects together.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { OUTPUT, normalizeProject, trimRange } from './project.js';
import { buildTimeMap, zoomExpr, popExpr } from './timeline.js';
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
  const tm = buildTimeMap(project);
  const { start, end } = tm;
  const L = tm.length;
  const O = (s) => tm.toOut(s); // source time -> output time
  const { layout } = overlays;
  const box = layout.clipBox;
  const { crop } = layout;
  const fps = OUTPUT.fps;
  const scaledW = even(Math.max(box.w, project.clip.width * crop.scale));
  const scaledH = even(Math.max(box.h, project.clip.height * crop.scale));
  const cropX = Math.round(Math.min(Math.max(0, crop.sx * crop.scale), scaledW - box.w));
  const cropY = Math.round(Math.min(Math.max(0, crop.sy * crop.scale), scaledH - box.h));
  const visible = (a, b) => b > start && a < end;

  const inputs = ['-ss', f3(start), '-t', f3(end - start), '-i', project.clip.path, '-i', overlays.basePath];
  const graph = [];
  graph.push(`color=c=black:s=${OUTPUT.width}x${OUTPUT.height}:r=${fps}:d=${f3(L)}[bg]`);
  graph.push(`[bg][1:v]overlay=0:0:format=auto[b0]`);

  // Clip picture: frame it, then hold still wherever a meme pauses it.
  graph.push(`[0:v]fps=${fps},scale=${scaledW}:${scaledH}:flags=lanczos,crop=${box.w}:${box.h}:${cropX}:${cropY},setsar=1[cv]`);
  const cuts = [start, ...tm.pauses.map((p) => p.at), end];
  let clipLabel = 'cv';
  if (tm.pauses.length) {
    const n = cuts.length - 1;
    graph.push(`[cv]split=${n}${Array.from({ length: n }, (_, i) => `[cs${i}]`).join('')}`);
    const parts = [];
    for (let i = 0; i < n; i++) {
      const chain = [`trim=start=${f3(cuts[i] - start)}:end=${f3(cuts[i + 1] - start)}`, 'setpts=PTS-STARTPTS'];
      if (i < tm.pauses.length) chain.push(`tpad=stop_mode=clone:stop_duration=${f3(tm.pauses[i].duration)}`);
      graph.push(`[cs${i}]${chain.join(',')}[cp${i}]`);
      parts.push(`[cp${i}]`);
    }
    graph.push(`${parts.join('')}concat=n=${n}:v=1:a=0[cvp]`);
    clipLabel = 'cvp';
  }

  // Effects on the clip only (banner stays clean).
  const fxChain = [];
  for (const fx of project.effects) {
    if (fx.type !== 'bw' || !visible(fx.start, fx.end)) continue;
    const en = `between(t,${f3(O(Math.max(fx.start, start)))},${f3(O(Math.min(fx.end, end)))})`;
    fxChain.push(`hue=s=0:enable='${en}'`);
    if (fx.darken > 0) {
      fxChain.push(`eq=brightness=${(-fx.darken * 0.6).toFixed(3)}:contrast=${(1 + fx.darken * 0.4).toFixed(3)}:enable='${en}'`);
    }
  }
  const zooms = project.effects.filter((fx) => fx.type === 'zoom' && visible(fx.start, fx.end));
  if (zooms.length) {
    let z = '1';
    let dx = '0';
    let dy = '0';
    for (const fx of [...zooms].reverse()) {
      const a = O(Math.max(fx.start, start));
      const b = O(Math.min(fx.end, end));
      const e = zoomExpr(fx, a);
      const sub = (x) => x.replace(/T/g, 'it');
      const on = `between(it,${f3(a)},${f3(b)})`;
      z = `if(${on},${sub(e.z)},${z})`;
      dx = `if(${on},${sub(e.dx)},${dx})`;
      dy = `if(${on},${sub(e.dy)},${dy})`;
    }
    fxChain.push(
      `zoompan=z='${z}':x='(iw-iw/zoom)/2+iw*${dx}':y='(ih-ih/zoom)/2+ih*${dy}':d=1:s=${box.w}x${box.h}:fps=${fps}`,
    );
  }
  if (fxChain.length) {
    graph.push(`[${clipLabel}]${fxChain.join(',')}[cfx]`);
    clipLabel = 'cfx';
  }
  graph.push(`[b0][${clipLabel}]overlay=${box.x}:${box.y}:eof_action=repeat[v0]`);

  let last = 'v0';
  let inputIndex = 2;
  const audioInputs = []; // { index, ins, outAt }

  // Memes go on top of the clip, under the captions.
  const memes = project.inserts.filter((i) => i.kind === 'meme' && visible(i.at, i.at + i.duration));
  memes.forEach((m, i) => {
    const from = m.pauseClip ? Math.max(m.at, start + 0.05) : Math.max(m.at, start);
    const skip = m.pauseClip ? 0 : from - m.at;
    const dur = m.pauseClip ? m.duration : m.at + m.duration - from;
    const outAt = O(from);
    if (m.media === 'image') {
      inputs.push('-loop', '1', '-framerate', String(fps), '-t', f3(dur), '-i', m.path);
    } else {
      inputs.push('-ss', f3(m.offset + skip), '-t', f3(dur), '-i', m.path);
    }
    const chain = [
      `fps=${fps}`,
      `scale=${box.w}:${box.h}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${box.w}:${box.h}`,
      'setsar=1',
    ];
    if (m.bw) chain.push('hue=s=0');
    chain.push('format=yuva420p');
    if (m.mode === 'overlay' || m.opacity < 1) chain.push(`colorchannelmixer=aa=${m.opacity.toFixed(3)}`);
    chain.push(`setpts=PTS-STARTPTS+${f3(outAt)}/TB`);
    graph.push(`[${inputIndex}:v]${chain.join(',')}[m${i}]`);
    const en = `between(t,${f3(outAt)},${f3(outAt + dur - 0.001)})`;
    graph.push(`[${last}][m${i}]overlay=${box.x}:${box.y}:eof_action=pass:enable='${en}'[mv${i}]`);
    last = `mv${i}`;
    if (m.hasAudio && m.media !== 'image' && m.volume > 0) audioInputs.push({ index: inputIndex, ins: m, outAt });
    inputIndex += 1;
  });

  // Captions, optionally popping in.
  const pop = project.style.captionAnim === 'pop';
  overlays.captions.forEach((cap, i) => {
    if (!visible(cap.start, cap.end)) return;
    const a = O(Math.max(cap.start, start));
    const b = O(Math.min(cap.end, end));
    const en = `between(t,${f3(a)},${f3(b - 0.001)})`;
    if (pop) {
      inputs.push('-loop', '1', '-framerate', String(fps), '-t', f3(b - a + 0.05), '-i', cap.file);
      graph.push(`[${inputIndex}:v]format=rgba,setpts=PTS-STARTPTS+${f3(a)}/TB,scale=w='max(2,iw*(${popExpr(a)}))':h=-1:eval=frame[cp_${i}]`);
      const cx = cap.box.x + cap.box.w / 2;
      const cy = cap.box.y + cap.box.h / 2;
      graph.push(`[${last}][cp_${i}]overlay=x='${cx.toFixed(1)}-overlay_w/2':y='${cy.toFixed(1)}-overlay_h/2':eof_action=pass:enable='${en}'[c${i}]`);
    } else {
      inputs.push('-i', cap.file);
      graph.push(`[${last}][${inputIndex}:v]overlay=${cap.box.x}:${cap.box.y}:enable='${en}'[c${i}]`);
    }
    last = `c${i}`;
    inputIndex += 1;
  });
  if (overlays.watermark) {
    inputs.push('-i', overlays.watermark.file);
    graph.push(`[${last}][${inputIndex}:v]overlay=${overlays.watermark.box.x}:${overlays.watermark.box.y}[wm]`);
    last = 'wm';
    inputIndex += 1;
  }
  graph.push(`[${last}]format=yuv420p[vout]`);

  // Sounds.
  for (const snd of project.inserts) {
    if (snd.kind !== 'sound' || snd.volume <= 0 || !visible(snd.at, snd.at + snd.duration)) continue;
    const from = Math.max(snd.at, start);
    const dur = snd.at + snd.duration - from;
    inputs.push('-ss', f3(snd.offset + (from - snd.at)), '-t', f3(dur), '-i', snd.path);
    audioInputs.push({ index: inputIndex, ins: snd, outAt: O(from) });
    inputIndex += 1;
  }

  // Audio: silence bed + clip audio (silent during pauses, muted under loud
  // memes) + memes + sounds.
  const mix = ['[sil]'];
  graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f3(L)}[sil]`);
  if (project.clip.hasAudio) {
    graph.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo[ca]`);
    let audioLabel = 'ca';
    if (tm.pauses.length) {
      const n = cuts.length - 1;
      graph.push(`[ca]asplit=${n}${Array.from({ length: n }, (_, i) => `[as${i}]`).join('')}`);
      const parts = [];
      for (let i = 0; i < n; i++) {
        const chain = [`atrim=start=${f3(cuts[i] - start)}:end=${f3(cuts[i + 1] - start)}`, 'asetpts=PTS-STARTPTS'];
        if (i < tm.pauses.length) chain.push(`apad=pad_dur=${f3(tm.pauses[i].duration)}`);
        graph.push(`[as${i}]${chain.join(',')}[ap${i}]`);
        parts.push(`[ap${i}]`);
      }
      graph.push(`${parts.join('')}concat=n=${n}:v=0:a=1[cap]`);
      audioLabel = 'cap';
    }
    const mutes = [];
    for (const ins of project.inserts) {
      if (!ins.muteClip || ins.pauseClip || !visible(ins.at, ins.at + ins.duration)) continue;
      const a = O(Math.max(ins.at, start));
      mutes.push(`volume=0:enable='between(t,${f3(a)},${f3(a + ins.duration)})'`);
    }
    if (mutes.length) {
      graph.push(`[${audioLabel}]${mutes.join(',')}[cam]`);
      audioLabel = 'cam';
    }
    mix.push(`[${audioLabel}]`);
  }
  audioInputs.forEach(({ index, ins, outAt }, i) => {
    const delay = Math.round(outAt * 1000);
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
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', f3(L),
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
  if (trimRange(project).length <= 0) throw new Error('The trimmed clip is empty. Check the trim start and end.');
  const { length } = buildTimeMap(project);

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
