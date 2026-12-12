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
import { initAi } from './ai-ui.js';
import { initTrending } from './trending-ui.js';

const $ = (sel) => document.querySelector(sel);
const canvas = $('#preview');
const ctx = canvas.getContext('2d');
const video = $('#video');

let project = defaultProject();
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

function draw() {
  if (!layout) return;
  ctx.drawImage(baseCanvas, 0, 0);
  const t = video.currentTime || 0;
  const box = layout.clipBox;
  if (project.clip.path && video.readyState >= 2) {
    const { crop } = layout;
    const fx = activeEffect(project, t);
    ctx.save();
    if (fx) {
      const d = fx.darken;
      ctx.filter = `grayscale(1) brightness(${1 - d * 0.6}) contrast(${1 + d * 0.4})`;
    }
    ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, box.x, box.y, box.w, box.h);
    ctx.restore();
  } else {
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(box.x, box.y, box.w, box.h);
  }
  syncInserts(t);
  for (const ins of activeInserts(project, t)) {
    if (ins.kind !== 'meme') continue;
    const el = insertMedia.get(ins.id);
    if (!el) continue;
    const w = el.videoWidth || el.naturalWidth;
    const h = el.videoHeight || el.naturalHeight;
    if (!w || !h || (el.tagName === 'VIDEO' && el.readyState < 2)) continue;
    const scale = Math.max(box.w / w, box.h / h);
    const cw = box.w / scale;
    const ch = box.h / scale;
    ctx.save();
    ctx.globalAlpha = ins.mode === 'overlay' || ins.opacity < 1 ? ins.opacity : 1;
    if (ins.bw) ctx.filter = 'grayscale(1)';
    ctx.drawImage(el, (w - cw) / 2, (h - ch) / 2, cw, ch, box.x, box.y, box.w, box.h);
    ctx.restore();
  }
  for (const cap of activeCaptions(project, t)) {
    if (!cap.text.trim()) continue;
    const img = captionImage(cap);
    ctx.drawImage(img.canvas, img.box.x, img.box.y);
  }
  if (project.watermark.enabled && project.watermark.text.trim()) {
    const wm = layoutWatermark(ctx, project, layout);
    drawWatermark(ctx, project, wm, wm.box.x, wm.box.y);
  }
  updateTransport();
  highlightActive(t);
}

// ---------- memes & sounds in the preview ----------

const insertMedia = new Map(); // insert id -> <video>/<img>/<audio>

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
    el.addEventListener('seeked', () => video.paused && draw());
    el.addEventListener('loadeddata', () => video.paused && draw());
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
  const playing = !video.paused;
  let muteClip = false;
  const live = new Set();
  for (const ins of project.inserts) {
    live.add(ins.id);
    const el = mediaFor(ins);
    if (el.tagName === 'IMG') continue;
    const active = t >= ins.at && t < ins.at + ins.duration;
    if (!active) {
      if (!el.paused) el.pause();
      continue;
    }
    if (ins.muteClip) muteClip = true;
    el.muted = !(ins.kind === 'sound' || ins.hasAudio) || ins.volume === 0;
    el.volume = Math.min(1, ins.volume);
    const target = t - ins.at + ins.offset;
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
  if (video.currentTime >= end - 0.02) {
    video.pause();
    video.currentTime = start;
  }
  draw();
  rafId = video.paused ? null : requestAnimationFrame(loop);
}

// ---------- transport ----------

function updateTransport() {
  const { start, end } = trimRange(project);
  const scrub = $('#scrub');
  scrub.min = start;
  scrub.max = end || 1;
  if (document.activeElement !== scrub) scrub.value = video.currentTime;
  $('#time').textContent = `${fmt(video.currentTime - start)} / ${fmt(end - start)}`;
  $('#btn-play').textContent = video.paused ? '▶' : '❚❚';
}

function togglePlay() {
  if (!project.clip.path) return;
  if (video.paused) {
    const { start, end } = trimRange(project);
    if (video.currentTime < start || video.currentTime >= end - 0.05) video.currentTime = start;
    video.play();
    if (!rafId) rafId = requestAnimationFrame(loop);
  } else {
    video.pause();
  }
}

$('#btn-play').addEventListener('click', togglePlay);
$('#scrub').addEventListener('input', (e) => {
  video.currentTime = Number(e.target.value);
});
video.addEventListener('seeked', draw);
video.addEventListener('loadeddata', draw);
video.addEventListener('pause', () => {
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
    const darken = document.createElement('input');
    darken.type = 'range';
    darken.min = '0';
    darken.max = '0.6';
    darken.step = '0.01';
    darken.value = fx.darken;
    darken.title = 'How much darker';
    darken.addEventListener('input', () => {
      fx.darken = Number(darken.value);
      draw();
    });
    row.append(
      timeInput(fx.start, (v) => {
        fx.start = v;
        draw();
      }),
      timeInput(fx.end, (v) => {
        fx.end = v;
        draw();
      }),
      darken,
      deleteButton(() => {
        project.effects = project.effects.filter((f) => f !== fx);
        renderFxList();
        draw();
      }),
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
    const keepPath = projectPath;
    await setProject(p, keepPath);
  },
  toast,
  onCaptions: (caps) => {
    project.captions = caps;
    renderCaptionList();
    rebuildLayout();
  },
});

// ---------- project files ----------

async function setProject(p, path) {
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
}

$('#btn-new').addEventListener('click', () => setProject(defaultProject(), null));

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
window.__nve = { get project() { return project; }, loadClip, setProject, draw, library, placeFromLibrary };
