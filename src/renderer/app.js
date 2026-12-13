import {
  OUTPUT,
  defaultProject,
  normalizeProject,
  insertFromLibrary,
  activeInserts,
  newId,
  parseSrt,
  trimRange,
} from '../core/project.js';
import {
  collectEmoji,
  computeLayout,
  drawBase,
  layoutCaption,
  drawCaption,
  layoutWatermark,
  drawWatermark,
  activeEffect,
  activeCaptions,
} from '../core/draw.js';
import { initLibrary, fileUrl } from './library-ui.js';
import { zoomState, popScale } from '../core/timeline.js';
import { initAi } from './ai-ui.js';
import { initTrending } from './trending-ui.js';
import { initHistory, loadAutosave } from './history.js';
import { initTimeline } from './timeline.js';
import { initPresets } from './presets-ui.js';
import { applyPreset } from '../core/presets.js';

const $ = (sel) => document.querySelector(sel);
const canvas = $('#preview');
const ctx = canvas.getContext('2d');
const video = $('#video');

let project = defaultProject();
let history = null;
let presets = null;
let projectPath = null;
let layout = null;
let baseCanvas = null;
const captionCache = new Map();
const emoji = new Map();

// ---------- helpers ----------

function fmt(t) {
  if (!Number.isFinite(t)) t = 0;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

const round2 = (n) => Math.round(n * 100) / 100;

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function ensureEmoji() {
  const missing = collectEmoji(project).filter((n) => !emoji.has(n));
  await Promise.all(
    missing.map(
      (name) =>
        new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            emoji.set(name, img);
            resolve();
          };
          img.onerror = () => {
            emoji.set(name, null);
            resolve();
          };
          img.src = `../../node_modules/@twemoji/svg/${name}.svg`;
        }),
    ),
  );
}

// ---------- drawing ----------

async function rebuildLayout() {
  await ensureEmoji();
  layout = computeLayout(ctx, project);
  baseCanvas = baseCanvas || document.createElement('canvas');
  baseCanvas.width = OUTPUT.width;
  baseCanvas.height = OUTPUT.height;
  drawBase(baseCanvas.getContext('2d'), project, layout, emoji);
  captionCache.clear();
  draw();
}

function captionImage(cap) {
  const key = `${cap.text}|${project.style.captionSize}|${layout.clipBox.y}`;
  let entry = captionCache.get(key);
  if (!entry) {
    const meas = layoutCaption(ctx, project, layout, cap.text);
    const c = document.createElement('canvas');
    c.width = meas.box.w;
    c.height = meas.box.h;
    drawCaption(c.getContext('2d'), meas, 0, 0, emoji);
    entry = { canvas: c, box: meas.box };
    captionCache.set(key, entry);
  }
  return entry;
}

function memeFrameSize(el) {
  const w = el.videoWidth || el.naturalWidth;
  const h = el.videoHeight || el.naturalHeight;
  if (!w || !h || (el.tagName === 'VIDEO' && el.readyState < 2)) return null;
  return { w, h };
}

// Is this meme on screen at source time t?
function memeVisible(ins, t) {
  if (ins.pauseClip) {
    if (pauseState) return pauseState.ins.id === ins.id;
    return !isPlaying() && Math.abs(t - ins.at) < 0.02;
  }
  return t >= ins.at && t < ins.at + ins.duration;
}

function draw() {
  if (!layout) return;
  ctx.drawImage(baseCanvas, 0, 0);
  const t = video.currentTime || 0;
  const box = layout.clipBox;
  if (project.clip.path && video.readyState >= 2) {
    let { sx, sy, sw, sh } = layout.crop;
    const zfx = activeEffect(project, t, 'zoom');
    if (zfx) {
      const zs = zoomState(zfx, t - zfx.start);
      const nw = sw / zs.z;
      const nh = sh / zs.z;
      sx += (sw - nw) / 2 + zs.dx * sw;
      sy += (sh - nh) / 2 + zs.dy * sh;
      sw = nw;
      sh = nh;
    }
    const fx = activeEffect(project, t, 'bw');
    ctx.save();
    if (fx) {
      const d = fx.darken;
      ctx.filter = `grayscale(1) brightness(${1 - d * 0.6}) contrast(${1 + d * 0.4})`;
    }
    ctx.drawImage(video, sx, sy, sw, sh, box.x, box.y, box.w, box.h);
    ctx.restore();
  } else {
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(box.x, box.y, box.w, box.h);
  }
  syncInserts(t);
  for (const ins of project.inserts) {
    if (ins.kind !== 'meme' || !memeVisible(ins, t)) continue;
    const el = insertMedia.get(ins.id);
    const size = el && memeFrameSize(el);
    if (!size) continue;
    const scale = Math.max(box.w / size.w, box.h / size.h);
    const cw = box.w / scale;
    const ch = box.h / scale;
    ctx.save();
    ctx.globalAlpha = ins.mode === 'overlay' || ins.opacity < 1 ? ins.opacity : 1;
    if (ins.bw) ctx.filter = 'grayscale(1)';
    ctx.drawImage(el, (size.w - cw) / 2, (size.h - ch) / 2, cw, ch, box.x, box.y, box.w, box.h);
    ctx.restore();
  }
  for (const cap of activeCaptions(project, t)) {
    if (!cap.text.trim()) continue;
    const img = captionImage(cap);
    const k = project.style.captionAnim === 'pop' ? popScale(t - cap.start) : 1;
    const w = img.box.w * k;
    const h = img.box.h * k;
    ctx.drawImage(img.canvas, img.box.x + (img.box.w - w) / 2, img.box.y + (img.box.h - h) / 2, w, h);
  }
  if (project.watermark.enabled && project.watermark.text.trim()) {
    const wm = layoutWatermark(ctx, project, layout);
    drawWatermark(ctx, project, wm, wm.box.x, wm.box.y);
  }
  updateTransport();
  highlightActive(t);
  if (window.__timeline) {
    window.__timeline.sync();
    window.__timeline.playhead(t);
  }
}

// ---------- memes & sounds in the preview ----------

const insertMedia = new Map(); // insert id -> <video>/<img>/<audio>
let pauseState = null; // { ins, t0 } while a meme is pausing the clip
let internalPause = false;
let lastT = 0;

function isPlaying() {
  return !video.paused || Boolean(pauseState);
}

function mediaFor(ins) {
  let el = insertMedia.get(ins.id);
  if (el && el.dataset.src === ins.path) return el;
  if (el) el.pause && el.pause();
  if (ins.kind === 'meme' && ins.media === 'image') {
    el = new Image();
  } else if (ins.kind === 'meme') {
    el = document.createElement('video');
    el.playsInline = true;
    el.preload = 'auto';
    el.addEventListener('seeked', () => !isPlaying() && draw());
    el.addEventListener('loadeddata', () => !isPlaying() && draw());
  } else {
    el = new Audio();
    el.preload = 'auto';
  }
  el.dataset.src = ins.path;
  el.src = fileUrl(ins.path);
  if (el.tagName === 'IMG') el.onload = () => draw();
  insertMedia.set(ins.id, el);
  return el;
}

function syncInserts(t) {
  let muteClip = false;
  const live = new Set();
  for (const ins of project.inserts) {
    live.add(ins.id);
    const el = mediaFor(ins);
    if (el.tagName === 'IMG') continue;
    let active;
    let target;
    let playing;
    if (ins.pauseClip) {
      active = memeVisible(ins, t);
      const elapsed = pauseState && pauseState.ins.id === ins.id ? (performance.now() - pauseState.t0) / 1000 : 0;
      target = ins.offset + elapsed;
      playing = Boolean(pauseState);
    } else {
      active = t >= ins.at && t < ins.at + ins.duration;
      target = t - ins.at + ins.offset;
      playing = !video.paused;
    }
    if (!active) {
      if (!el.paused) el.pause();
      continue;
    }
    if (ins.muteClip && !ins.pauseClip) muteClip = true;
    el.muted = !(ins.kind === 'sound' || ins.hasAudio) || ins.volume === 0;
    el.volume = Math.min(1, ins.volume);
    if (playing) {
      if (Math.abs(el.currentTime - target) > 0.25) el.currentTime = target;
      if (el.paused) el.play().catch(() => {});
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > 0.04) el.currentTime = target;
    }
  }
  for (const [id, el] of insertMedia) {
    if (!live.has(id)) {
      if (el.pause) el.pause();
      insertMedia.delete(id);
    }
  }
  video.muted = muteClip;
}

let rafId = null;
function loop() {
  const { start, end } = trimRange(project);
  if (pauseState) {
    if ((performance.now() - pauseState.t0) / 1000 >= pauseState.ins.duration) {
      pauseState = null;
      video.play();
    }
  } else if (!video.paused) {
    const t = video.currentTime;
    const hit = project.inserts.find(
      (i) => i.kind === 'meme' && i.pauseClip && i.at > lastT && i.at <= t + 0.02 && i.at >= start && i.at < end,
    );
    if (hit) {
      internalPause = true;
      video.pause();
      video.currentTime = hit.at;
      pauseState = { ins: hit, t0: performance.now() };
      lastT = hit.at;
      draw();
      rafId = requestAnimationFrame(loop);
      return;
    } else if (t >= end - 0.02) {
      video.pause();
      video.currentTime = start;
    }
    lastT = t;
  }
  draw();
  rafId = isPlaying() ? requestAnimationFrame(loop) : null;
}

// ---------- transport ----------

function updateTransport() {
  const { start, end } = trimRange(project);
  const scrub = $('#scrub');
  scrub.min = start;
  scrub.max = end || 1;
  if (document.activeElement !== scrub) scrub.value = video.currentTime;
  $('#time').textContent = `${fmt(video.currentTime - start)} / ${fmt(end - start)}`;
  $('#btn-play').textContent = isPlaying() ? '❚❚' : '▶';
}

function togglePlay() {
  if (!project.clip.path) return;
  if (!isPlaying()) {
    const { start, end } = trimRange(project);
    if (video.currentTime < start || video.currentTime >= end - 0.05) video.currentTime = start;
    lastT = video.currentTime - 0.001;
    video.play();
    if (!rafId) rafId = requestAnimationFrame(loop);
  } else {
    pauseState = null;
    video.pause();
    draw();
  }
}

$('#btn-play').addEventListener('click', togglePlay);
$('#scrub').addEventListener('input', (e) => {
  video.currentTime = Number(e.target.value);
});
video.addEventListener('seeked', draw);
video.addEventListener('loadeddata', draw);
video.addEventListener('pause', () => {
  if (internalPause) {
    internalPause = false;
    return;
  }
  for (const el of insertMedia.values()) if (el.pause) el.pause();
  draw();
});
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (e.code === 'Space' && !['input', 'textarea', 'select', 'button'].includes(tag)) {
    e.preventDefault();
    togglePlay();
  }
});

// ---------- clip loading ----------

async function loadClip(info) {
  if (!info) return;
  Object.assign(project.clip, {
    path: info.path,
    width: info.width,
    height: info.height,
    duration: info.duration,
    hasAudio: info.hasAudio,
    trimStart: 0,
    trimEnd: 0,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
  });
  await setVideoSource();
  syncForm();
  rebuildLayout();
}

async function setVideoSource() {
  $('#empty-hint').classList.toggle('hidden', Boolean(project.clip.path));
  $('#clip-name').textContent = project.clip.path
    ? project.clip.path.split(/[\\/]/).pop()
    : 'No clip loaded';
  if (!project.clip.path) {
    video.removeAttribute('src');
    video.load();
    return;
  }
  video.src = fileUrl(project.clip.path);
  await new Promise((resolve) => {
    video.addEventListener('loadeddata', resolve, { once: true });
    video.addEventListener('error', resolve, { once: true });
  });
  if (video.error) toast('This video could not be previewed, but export may still work.');
  video.currentTime = trimRange(project).start;
}

async function pickClip() {
  try {
    await loadClip(await window.api.openClip());
  } catch (err) {
    toast(`Could not open that file: ${err.message}`);
  }
}
$('#btn-open-clip').addEventListener('click', pickClip);
$('#btn-open-clip-hint').addEventListener('click', pickClip);

const drop = $('#drop-zone');
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('drag');
});
drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
drop.addEventListener('drop', async (e) => {
  e.preventDefault();
  drop.classList.remove('drag');
  const libId = e.dataTransfer.getData('application/x-nve-item');
  if (libId) {
    const item = library.get(libId);
    if (item) placeFromLibrary(item, 'cover');
    return;
  }
  const file = e.dataTransfer.files[0];
  if (!file) return;
  try {
    await loadClip(await window.api.probeClip(window.api.pathForFile(file)));
  } catch (err) {
    toast(`Could not open that file: ${err.message}`);
  }
});

// ---------- form binding ----------

// [selector, getter, setter, needsLayout]
const bindings = [
  ['#trim-start', () => project.clip.trimStart, (v) => (project.clip.trimStart = Math.max(0, +v || 0)), false],
  ['#trim-end', () => project.clip.trimEnd || project.clip.duration, (v) => (project.clip.trimEnd = +v || 0), false],
  ['#clip-aspect', () => project.clip.aspect, (v) => (project.clip.aspect = v), true],
  ['#clip-zoom', () => project.clip.zoom, (v) => (project.clip.zoom = +v), true],
  ['#clip-offx', () => project.clip.offsetX, (v) => (project.clip.offsetX = +v), true],
  ['#clip-offy', () => project.clip.offsetY, (v) => (project.clip.offsetY = +v), true],
  ['#layout-offy', () => project.style.layoutOffsetY, (v) => (project.style.layoutOffsetY = +v), true],
  ['#hook-text', () => project.hook.text, (v) => (project.hook.text = v), true],
  ['#hook-color', () => project.style.hookColor, (v) => (project.style.hookColor = v), true],
  ['#accent-color', () => project.style.accentColor, (v) => (project.style.accentColor = v), true],
  ['#bg-color', () => project.style.background, (v) => (project.style.background = v), true],
  ['#hook-size', () => project.style.hookMaxSize, (v) => (project.style.hookMaxSize = +v), true],
  ['#cap-size', () => project.style.captionSize, (v) => (project.style.captionSize = +v), true],
  ['#cap-pop', () => project.style.captionAnim === 'pop', (v) => (project.style.captionAnim = v ? 'pop' : 'none'), false],
  ['#wm-enabled', () => project.watermark.enabled, (v) => (project.watermark.enabled = v), false],
  ['#wm-text', () => project.watermark.text, (v) => (project.watermark.text = v), false],
  ['#wm-pos', () => project.watermark.position, (v) => (project.watermark.position = v), false],
  ['#wm-opacity', () => project.watermark.opacity, (v) => (project.watermark.opacity = +v), false],
];

for (const [sel, , set, needsLayout] of bindings) {
  const el = $(sel);
  const ev = el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'color' ? 'input' : 'input';
  el.addEventListener(ev, () => {
    set(el.type === 'checkbox' ? el.checked : el.value);
    if (needsLayout) rebuildLayout();
    else draw();
  });
}

function syncForm() {
  for (const [sel, get] of bindings) {
    const el = $(sel);
    const v = get();
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else el.value = typeof v === 'number' ? round2(v) : v ?? '';
  }
  renderCaptionList();
  renderFxList();
  renderInsertList();
}

document.querySelectorAll('[data-set-trim]').forEach((btn) =>
  btn.addEventListener('click', () => {
    const t = round2(video.currentTime);
    if (btn.dataset.setTrim === 'start') project.clip.trimStart = t;
    else project.clip.trimEnd = t;
    syncForm();
    draw();
  }),
);

// ---------- captions ----------

function timeInput(value, onChange) {
  const el = document.createElement('input');
  el.type = 'number';
  el.step = '0.1';
  el.min = '0';
  el.value = round2(value);
  el.addEventListener('input', () => onChange(Number(el.value) || 0));
  return el;
}

function deleteButton(onClick) {
  const b = document.createElement('button');
  b.className = 'danger';
  b.title = 'Delete';
  b.textContent = '✕';
  b.addEventListener('click', onClick);
  return b;
}

function renderCaptionList() {
  const list = $('#cap-list');
  list.replaceChildren();
  $('#cap-count').textContent = project.captions.length;
  for (const cap of project.captions) {
    const row = document.createElement('div');
    row.className = 'item';
    row.dataset.id = cap.id;
    const text = document.createElement('input');
    text.type = 'text';
    text.value = cap.text;
    text.addEventListener('input', () => {
      cap.text = text.value;
      ensureEmoji().then(draw);
    });
    text.addEventListener('focus', () => {
      video.currentTime = Math.max(cap.start, trimRange(project).start);
    });
    row.append(
      timeInput(cap.start, (v) => {
        cap.start = v;
        draw();
      }),
      timeInput(cap.end, (v) => {
        cap.end = v;
        draw();
      }),
      text,
      deleteButton(() => {
        project.captions = project.captions.filter((c) => c !== cap);
        renderCaptionList();
        draw();
      }),
    );
    list.append(row);
  }
}

function sortCaptions() {
  project.captions.sort((a, b) => a.start - b.start);
}

$('#btn-add-cap').addEventListener('click', () => {
  const t = round2(video.currentTime);
  const next = project.captions.find((c) => c.start > t);
  const end = round2(Math.min(t + 1.2, next ? next.start : Infinity, trimRange(project).end || t + 1.2));
  const cap = { id: newId('cap'), start: t, end: Math.max(end, t + 0.1), text: 'New caption' };
  project.captions.push(cap);
  sortCaptions();
  renderCaptionList();
  draw();
  const input = document.querySelector(`.item[data-id="${cap.id}"] input[type="text"]`);
  if (input) {
    input.focus();
    input.select();
  }
});

$('#btn-import-srt').addEventListener('click', async () => {
  const text = await window.api.openSrt();
  if (!text) return;
  const caps = parseSrt(text);
  if (!caps.length) return toast('No captions found in that file.');
  project.captions = caps;
  renderCaptionList();
  rebuildLayout();
  toast(`Imported ${caps.length} captions.`);
});

// ---------- black & white ----------

function renderFxList() {
  const list = $('#fx-list');
  list.replaceChildren();
  $('#fx-count').textContent = project.effects.length;
  for (const fx of project.effects) {
    const row = document.createElement('div');
    row.className = 'item fx-item';
    row.dataset.id = fx.id;
    const label = document.createElement('span');
    label.className = 'fx-kind';
    label.textContent = fx.type === 'zoom' ? '🔍 Punch-in' : '⬛ B&W';
    const controls = document.createElement('div');
    controls.className = 'fx-controls';
    if (fx.type === 'zoom') {
      const amount = rangeInput(1.05, 1.6, 0.01, fx.amount, (v) => { fx.amount = v; draw(); });
      amount.title = 'How far it zooms in';
      const shake = rangeInput(0, 1, 0.05, fx.shake, (v) => { fx.shake = v; draw(); });
      shake.title = 'How much it shakes';
      controls.append(field('Zoom', amount), field('Shake', shake));
    } else {
      const darken = rangeInput(0, 0.6, 0.01, fx.darken, (v) => { fx.darken = v; draw(); });
      darken.title = 'How much darker';
      controls.append(field('Darker', darken));
    }
    row.append(
      timeInput(fx.start, (v) => { fx.start = v; draw(); }),
      timeInput(fx.end, (v) => { fx.end = v; draw(); }),
      label,
      deleteButton(() => {
        project.effects = project.effects.filter((f) => f !== fx);
        renderFxList();
        draw();
      }),
      controls,
    );
    list.append(row);
  }
}

$('#btn-add-fx').addEventListener('click', () => {
  const t = round2(video.currentTime);
  const end = round2(trimRange(project).end || t + 3);
  project.effects.push({ id: newId('fx'), type: 'bw', start: t, end: Math.max(end, t + 0.5), darken: 0.15 });
  project.effects.sort((a, b) => a.start - b.start);
  renderFxList();
  draw();
});

$('#btn-add-zoom').addEventListener('click', () => {
  const t = round2(video.currentTime);
  const end = round2(Math.min(t + 1.5, trimRange(project).end || t + 1.5));
  project.effects.push({ id: newId('fx'), type: 'zoom', start: t, end: Math.max(end, t + 0.3), amount: 1.25, shake: 0.6 });
  project.effects.sort((a, b) => a.start - b.start);
  renderFxList();
  draw();
});

function highlightActive(t) {
  document.querySelectorAll('#cap-list .item').forEach((row) => {
    const cap = project.captions.find((c) => c.id === row.dataset.id);
    row.classList.toggle('active', Boolean(cap && t >= cap.start && t < cap.end));
  });
  document.querySelectorAll('#ins-list .ins-item').forEach((row) => {
    const ins = project.inserts.find((i) => i.id === row.dataset.id);
    row.classList.toggle('active', Boolean(ins && t >= ins.at && t < ins.at + ins.duration));
  });
  document.querySelectorAll('#fx-list .item').forEach((row) => {
    const fx = project.effects.find((f) => f.id === row.dataset.id);
    row.classList.toggle('active', Boolean(fx && t >= fx.start && t < fx.end));
  });
}

// ---------- memes & sounds list ----------

function field(labelText, input) {
  const l = document.createElement('label');
  l.textContent = labelText;
  l.append(input);
  return l;
}

function checkField(labelText, checked, onChange) {
  const l = document.createElement('label');
  l.className = 'check';
  const c = document.createElement('input');
  c.type = 'checkbox';
  c.checked = checked;
  c.addEventListener('input', () => onChange(c.checked));
  l.append(c, document.createTextNode(labelText));
  return l;
}

function rangeInput(min, max, step, value, onChange) {
  const r = document.createElement('input');
  r.type = 'range';
  r.min = min;
  r.max = max;
  r.step = step;
  r.value = value;
  r.addEventListener('input', () => onChange(Number(r.value)));
  return r;
}

function renderInsertList() {
  const list = $('#ins-list');
  list.replaceChildren();
  $('#ins-count').textContent = project.inserts.length;
  for (const ins of project.inserts) {
    const row = document.createElement('div');
    row.className = 'ins-item';
    row.dataset.id = ins.id;
    const head = document.createElement('div');
    head.className = 'ins-head';
    const kindEl = document.createElement('span');
    kindEl.className = 'kind';
    kindEl.textContent = ins.kind === 'meme' ? '🖼 meme' : '🔊 sound';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = ins.name || ins.path.split(/[\\/]/).pop();
    name.title = 'Jump here';
    name.style.cursor = 'pointer';
    name.addEventListener('click', () => (video.currentTime = Math.max(ins.at, trimRange(project).start)));
    head.append(
      kindEl,
      name,
      deleteButton(() => {
        project.inserts = project.inserts.filter((i) => i !== ins);
        renderInsertList();
        draw();
      }),
    );
    const grid = document.createElement('div');
    grid.className = 'ins-grid';
    grid.append(
      field('Starts at (s)', timeInput(ins.at, (v) => { ins.at = v; draw(); })),
      field('Length (s)', timeInput(ins.duration, (v) => { ins.duration = Math.max(0.1, v); draw(); })),
    );
    if (ins.kind === 'meme') {
      const mode = document.createElement('select');
      mode.innerHTML = '<option value="cover">Covers the clip</option><option value="overlay">See-through</option>';
      mode.value = ins.mode;
      mode.addEventListener('input', () => {
        ins.mode = mode.value;
        ins.opacity = ins.mode === 'overlay' ? 0.45 : 1;
        if (ins.mode === 'overlay') ins.pauseClip = false;
        renderInsertList();
        draw();
      });
      grid.append(field('Style', mode));
      if (ins.mode === 'overlay') {
        grid.append(field('See-through', rangeInput(0.1, 0.9, 0.05, ins.opacity, (v) => { ins.opacity = v; draw(); })));
      } else {
        grid.append(document.createElement('span'));
      }
      grid.append(checkField('Black & white', ins.bw, (v) => { ins.bw = v; draw(); }));
      if (ins.mode !== 'overlay') {
        grid.append(checkField('Pause the clip', ins.pauseClip, (v) => { ins.pauseClip = v; draw(); }));
      }
    }
    if (ins.kind === 'sound' || ins.hasAudio) {
      grid.append(field('Volume', rangeInput(0, 2, 0.05, ins.volume, (v) => { ins.volume = v; draw(); })));
    }
    grid.append(checkField('Mute clip sound', ins.muteClip, (v) => { ins.muteClip = v; draw(); }));
    row.append(head, grid);
    list.append(row);
  }
}

function placeFromLibrary(item, mode) {
  if (!project.clip.path) return toast('Open a clip first.');
  const ins = insertFromLibrary(item, round2(video.currentTime), mode);
  project.inserts.push(ins);
  project.inserts.sort((a, b) => a.at - b.at);
  renderInsertList();
  draw();
  toast(`Added "${item.name}" at ${fmt(ins.at)}.`);
}

const library = initLibrary({ onPlace: placeFromLibrary, toast });

initTrending({
  toast,
  onLibraryChanged: (state) => library.refresh(state),
  openSettings: (msg) => document.dispatchEvent(new CustomEvent('nve:open-settings', { detail: msg })),
});

initAi({
  getProject: () => project,
  setProjectData: async (p) => {
    await setProject(p, projectPath, { keepHistory: true });
  },
  toast,
  onCaptions: (caps) => {
    project.captions = caps;
    renderCaptionList();
    rebuildLayout();
  },
});

// ---------- project files ----------

// Used by undo/redo: same as setProject but keeps the video loaded when the
// clip did not change, so undo is instant.
async function restoreProject(p) {
  const samePath = normalizeProject(p).clip.path === project.clip.path;
  if (!samePath) return setProject(p, projectPath, { keepHistory: true });
  const t = video.currentTime;
  project = normalizeProject(p);
  syncForm();
  await rebuildLayout();
  video.currentTime = t;
  document.dispatchEvent(new CustomEvent("nve:project-loaded"));
}

async function setProject(p, path, { keepHistory = false } = {}) {
  video.pause();
  project = normalizeProject(p);
  projectPath = path;
  if (project.clip.path && (!project.clip.width || !project.clip.duration)) {
    try {
      const info = await window.api.probeClip(project.clip.path);
      Object.assign(project.clip, {
        width: info.width,
        height: info.height,
        duration: info.duration,
        hasAudio: info.hasAudio,
      });
    } catch (err) {
      toast(`Could not find the clip: ${project.clip.path}`);
    }
  }
  await setVideoSource();
  syncForm();
  await rebuildLayout();
  if (!keepHistory && history) history.reset();
  document.dispatchEvent(new CustomEvent('nve:project-loaded'));
}

// A new project starts with the look of the preset marked ★.
function freshProject() {
  const base = defaultProject();
  if (!presets) return base;
  const preset = presets.defaultPreset();
  const p = applyPreset(base, preset);
  p.presetId = preset.id;
  return p;
}

$('#btn-new').addEventListener('click', () => setProject(freshProject(), null));

$('#btn-open').addEventListener('click', async () => {
  try {
    const r = await window.api.openProject();
    if (r) await setProject(r.project, r.path);
  } catch (err) {
    toast(`Could not open project: ${err.message}`);
  }
});

$('#btn-save').addEventListener('click', async () => {
  const file = await window.api.saveProject(project, projectPath);
  if (file) {
    projectPath = file;
    toast('Project saved.');
  }
});

// ---------- export ----------

const modal = $('#export-modal');
let exportedFile = null;
window.api.onExportProgress((p) => {
  $('#export-bar').style.width = `${Math.round(p * 100)}%`;
  $('#export-msg').textContent = `${Math.round(p * 100)}%`;
});

$('#btn-export').addEventListener('click', async () => {
  if (!project.clip.path) return toast('Open a clip first.');
  video.pause();
  exportedFile = null;
  $('#export-title').textContent = 'Exporting…';
  $('#export-bar').style.width = '0%';
  $('#export-msg').textContent = 'Preparing…';
  $('#btn-export-show').classList.add('hidden');
  $('#btn-export-cancel').textContent = 'Cancel';
  modal.classList.remove('hidden');
  const r = await window.api.exportVideo(project);
  if (r.cancelled) {
    modal.classList.add('hidden');
    return;
  }
  if (r.error) {
    $('#export-title').textContent = 'Export failed';
    $('#export-msg').textContent = r.error.slice(0, 600);
  } else {
    exportedFile = r.file;
    $('#export-title').textContent = 'Done';
    $('#export-bar').style.width = '100%';
    $('#export-msg').textContent = r.file;
    $('#btn-export-show').classList.remove('hidden');
  }
  $('#btn-export-cancel').textContent = 'Close';
});

$('#btn-export-cancel').addEventListener('click', () => {
  if ($('#btn-export-cancel').textContent === 'Cancel') window.api.cancelExport();
  modal.classList.add('hidden');
});
$('#btn-export-show').addEventListener('click', () => exportedFile && window.api.showInFolder(exportedFile));

// ---------- start ----------

await document.fonts.load('800 60px Montserrat');
await document.fonts.load('700 30px Montserrat');
syncForm();
await rebuildLayout();
history = initHistory({ getProject: () => project, restore: restoreProject, toast });
presets = await initPresets({
  getProject: () => project,
  toast,
  applyLook: (next) => {
    project.style = next.style;
    project.watermark = next.watermark;
    project.clip.aspect = next.clip.aspect;
    project.presetId = next.presetId;
    syncForm();
    rebuildLayout();
    document.dispatchEvent(new CustomEvent('nve:changed'));
  },
});
window.__timeline = initTimeline({
  root: $('#timeline'),
  getProject: () => project,
  getTime: () => video.currentTime || 0,
  seek: (t) => {
    if (!project.clip.path) return;
    video.currentTime = t;
    draw();
  },
  onLive: () => draw(),
  onCommit: () => {
    sortCaptions();
    renderCaptionList();
    renderFxList();
    renderInsertList();
    draw();
    document.dispatchEvent(new CustomEvent('nve:changed'));
  },
  onDelete: (kind, obj) => {
    if (kind === 'caption') project.captions = project.captions.filter((c) => c !== obj);
    else if (kind === 'effect') project.effects = project.effects.filter((e) => e !== obj);
    else if (kind === 'insert') project.inserts = project.inserts.filter((i) => i !== obj);
    syncForm();
    draw();
    document.dispatchEvent(new CustomEvent('nve:changed'));
  },
  onSplit: (cap, t) => {
    const words = cap.text.trim().split(/\s+/);
    const frac = (t - cap.start) / (cap.end - cap.start);
    const cut = Math.min(words.length - 1, Math.max(1, Math.round(words.length * frac)));
    const a = words.length > 1 ? words.slice(0, cut).join(' ') : cap.text;
    const b = words.length > 1 ? words.slice(cut).join(' ') : cap.text;
    const second = { id: newId('cap'), start: round2(t), end: cap.end, text: b };
    cap.end = round2(t);
    cap.text = a;
    project.captions.push(second);
    sortCaptions();
    renderCaptionList();
    draw();
    document.dispatchEvent(new CustomEvent('nve:changed'));
  },
  onEditCaption: (cap, text) => {
    cap.text = text;
    renderCaptionList();
    draw();
    document.dispatchEvent(new CustomEvent('nve:changed'));
  },
});
const saved = await loadAutosave();
if (saved && saved.project && saved.project.clip && saved.project.clip.path) {
  await setProject(saved.project, null);
  toast('Restored your last session. Press New to start over.');
} else {
  await setProject(freshProject(), null);
}
history.reset();
window.__nve = { get project() { return project; }, loadClip, setProject, draw, library, placeFromLibrary, get history() { return history; }, timeline: window.__timeline, presets };
