// The project file: everything the app needs to rebuild one edit.
// All times are in seconds of the SOURCE clip, so captions stay glued to the
// speech even if the trim changes.

export const PROJECT_VERSION = 1;

export const OUTPUT = { width: 1080, height: 1920, fps: 30 };

export const CLIP_ASPECTS = {
  source: null,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '5:4': 5 / 4,
  '1:1': 1,
  '4:5': 4 / 5,
};

export const WATERMARK_POSITIONS = [
  'clip-bottom-left',
  'clip-bottom-right',
  'clip-top-left',
  'clip-top-right',
  'frame-bottom-center',
];

export function defaultProject() {
  return {
    version: PROJECT_VERSION,
    clip: {
      path: '',
      width: 0,
      height: 0,
      duration: 0,
      hasAudio: true,
      trimStart: 0,
      trimEnd: 0, // 0 means "until the end"
      aspect: '5:4',
      zoom: 1,
      offsetX: 0, // -1 (left) .. 1 (right)
      offsetY: 0, // -1 (top) .. 1 (bottom)
    },
    // Wrap a word in *stars* to paint it in the accent colour.
    hook: { text: 'Bro took that as a *challenge* 💀💔' },
    captions: [], // { id, start, end, text }
    effects: [], // { id, type: 'bw', start, end, darken }
    watermark: {
      enabled: false,
      text: '@YourPage',
      position: 'clip-bottom-left',
      opacity: 0.7,
    },
    style: {
      background: '#ffffff',
      hookColor: '#111111',
      accentColor: '#e8173c',
      hookMaxSize: 84,
      captionSize: 54,
      layoutOffsetY: 0, // px, moves banner + clip together
    },
  };
}

let idCounter = 0;
export function newId(prefix) {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}

// Fill in anything missing (older files, hand-written JSON) and clamp values.
export function normalizeProject(input) {
  const base = defaultProject();
  const p = input && typeof input === 'object' ? input : {};
  const out = {
    version: PROJECT_VERSION,
    clip: { ...base.clip, ...(p.clip || {}) },
    hook: { ...base.hook, ...(p.hook || {}) },
    captions: Array.isArray(p.captions) ? p.captions : [],
    effects: Array.isArray(p.effects) ? p.effects : [],
    watermark: { ...base.watermark, ...(p.watermark || {}) },
    style: { ...base.style, ...(p.style || {}) },
  };
  out.captions = out.captions
    .filter((c) => c && typeof c.text === 'string')
    .map((c) => ({
      id: c.id || newId('cap'),
      start: num(c.start, 0),
      end: Math.max(num(c.end, 0), num(c.start, 0)),
      text: c.text,
    }))
    .sort((a, b) => a.start - b.start);
  out.effects = out.effects
    .filter((e) => e && e.type === 'bw')
    .map((e) => ({
      id: e.id || newId('fx'),
      type: 'bw',
      start: num(e.start, 0),
      end: Math.max(num(e.end, 0), num(e.start, 0)),
      darken: clamp(num(e.darken, 0.15), 0, 0.8),
    }))
    .sort((a, b) => a.start - b.start);
  if (!(out.clip.aspect in CLIP_ASPECTS)) out.clip.aspect = base.clip.aspect;
  out.clip.zoom = clamp(num(out.clip.zoom, 1), 1, 4);
  out.clip.offsetX = clamp(num(out.clip.offsetX, 0), -1, 1);
  out.clip.offsetY = clamp(num(out.clip.offsetY, 0), -1, 1);
  out.watermark.opacity = clamp(num(out.watermark.opacity, 0.7), 0, 1);
  if (!WATERMARK_POSITIONS.includes(out.watermark.position)) {
    out.watermark.position = base.watermark.position;
  }
  return out;
}

// Start and end of the part of the source clip that ends up in the video.
export function trimRange(project) {
  const { trimStart, trimEnd, duration } = project.clip;
  const start = Math.max(0, trimStart || 0);
  const end = trimEnd > start ? Math.min(trimEnd, duration || trimEnd) : duration;
  return { start, end, length: Math.max(0, end - start) };
}

// Parse "Bro took that as a *challenge* 💀💔" into runs of plain/accent text.
export function parseHook(text) {
  const runs = [];
  const re = /\*([^*]+)\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index), accent: false });
    runs.push({ text: m[1], accent: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), accent: false });
  return runs;
}

// Minimal .srt reader so captions written elsewhere can be imported.
export function parseSrt(srt) {
  const blocks = srt.replace(/\r/g, '').split(/\n\s*\n/);
  const caps = [];
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const [a, b] = lines[timeIdx].split('-->').map((s) => srtTime(s.trim()));
    const text = lines.slice(timeIdx + 1).join(' ').trim();
    if (text && Number.isFinite(a) && Number.isFinite(b)) {
      caps.push({ id: newId('cap'), start: a, end: b, text });
    }
  }
  return caps;
}

function srtTime(s) {
  const m = s.match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return NaN;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000;
}

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
