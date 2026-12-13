// Layout and drawing shared by the live preview (browser canvas) and the
// exporter (@napi-rs/canvas). Nothing in here touches the DOM or Node APIs,
// so both sides produce the exact same pixels.

import { OUTPUT, CLIP_ASPECTS, parseHook, clamp } from './project.js';

export const FONT_FAMILY = 'Montserrat';
const EMOJI_SCALE = 1.08;
const HOOK_PAD_X = 56;
const HOOK_PAD_TOP = 44;
const HOOK_PAD_BOTTOM = 30;
const HOOK_MAX_LINES = 3;
const CAPTION_MAX_WIDTH = 940;
const CAPTION_TOP_GAP = 22;

const segmenter =
  typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

function graphemes(str) {
  if (segmenter) return Array.from(segmenter.segment(str), (s) => s.segment);
  return Array.from(str);
}

export function isEmoji(g) {
  return EMOJI_RE.test(g);
}

// Twemoji file name for an emoji grapheme, e.g. "💀" -> "1f480".
export function emojiFileName(g) {
  const cps = Array.from(g, (c) => c.codePointAt(0));
  const keep = cps.includes(0x200d) ? cps : cps.filter((c) => c !== 0xfe0f);
  return keep.map((c) => c.toString(16)).join('-');
}

// Every emoji file a project needs, so callers can load them before drawing.
export function collectEmoji(project) {
  const names = new Set();
  const texts = [project.hook.text, ...project.captions.map((c) => c.text)];
  for (const t of texts) {
    for (const g of graphemes(t || '')) if (isEmoji(g)) names.add(emojiFileName(g));
  }
  return [...names];
}

function font(weight, size) {
  return `${weight} ${size}px ${FONT_FAMILY}`;
}

// Turn runs [{text, accent}] into words made of pieces (text or emoji),
// keeping track of where the original spaces were.
function toWords(runs) {
  const words = [];
  let current = null;
  for (const run of runs) {
    for (const part of run.text.split(/(\s+)/)) {
      if (part === '') continue;
      if (/^\s+$/.test(part)) {
        if (part.includes('\n')) words.push({ newline: true });
        current = null;
        continue;
      }
      if (!current) {
        current = { pieces: [] };
        words.push(current);
      }
      let buf = '';
      for (const g of graphemes(part)) {
        if (isEmoji(g)) {
          if (buf) current.pieces.push({ kind: 'text', text: buf, accent: run.accent });
          buf = '';
          current.pieces.push({ kind: 'emoji', text: g, file: emojiFileName(g) });
        } else {
          buf += g;
        }
      }
      if (buf) current.pieces.push({ kind: 'text', text: buf, accent: run.accent });
    }
  }
  return words;
}

function measureWord(ctx, word, size) {
  let w = 0;
  for (const p of word.pieces) {
    p.width = p.kind === 'emoji' ? size * EMOJI_SCALE : ctx.measureText(p.text).width;
    w += p.width;
  }
  word.width = w;
  return w;
}

function wrapWords(ctx, words, size, maxWidth) {
  const space = ctx.measureText(' ').width;
  const lines = [];
  let line = { words: [], width: 0 };
  for (const word of words) {
    if (word.newline) {
      if (line.words.length) lines.push(line);
      line = { words: [], width: 0 };
      continue;
    }
    const w = measureWord(ctx, word, size);
    const add = line.words.length ? space + w : w;
    if (line.words.length && line.width + add > maxWidth) {
      lines.push(line);
      line = { words: [word], width: w };
    } else {
      line.words.push(word);
      line.width += add;
    }
  }
  if (line.words.length) lines.push(line);
  return { lines, space };
}

function drawLines(ctx, block, opts, emoji) {
  const { lines, space, size, lineHeight } = block;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = font(opts.weight, size);
  lines.forEach((line, i) => {
    let x = opts.centerX - line.width / 2;
    const y = opts.top + lineHeight * i + lineHeight / 2;
    line.words.forEach((word, wi) => {
      if (wi > 0) x += space;
      for (const p of word.pieces) {
        if (p.kind === 'emoji') {
          const img = emoji && emoji.get(p.file);
          const s = size * EMOJI_SCALE * 0.92;
          const ex = x + (p.width - s) / 2;
          if (img) {
            ctx.drawImage(img, ex, y - s / 2, s, s);
          } else {
            ctx.fillStyle = opts.fill;
            ctx.fillText(p.text, x, y);
          }
        } else {
          if (opts.stroke) {
            ctx.lineJoin = 'round';
            ctx.miterLimit = 2;
            ctx.lineWidth = opts.strokeWidth;
            ctx.strokeStyle = opts.stroke;
            ctx.strokeText(p.text, x, y);
          }
          ctx.fillStyle = p.accent ? opts.accentFill : opts.fill;
          ctx.fillText(p.text, x, y);
        }
        x += p.width;
      }
    });
  });
}

// Largest font size (up to hookMaxSize) that fits the hook in 3 lines.
function layoutHook(ctx, project) {
  const runs = parseHook(project.hook.text || '');
  const maxWidth = OUTPUT.width - HOOK_PAD_X * 2;
  let size = project.style.hookMaxSize;
  let block;
  for (; size >= 36; size -= 2) {
    ctx.font = font(800, size);
    const words = toWords(runs);
    block = wrapWords(ctx, words, size, maxWidth);
    if (block.lines.length <= HOOK_MAX_LINES) break;
  }
  const lineHeight = Math.round(size * 1.2);
  const textHeight = block.lines.length * lineHeight;
  const height = block.lines.length ? HOOK_PAD_TOP + textHeight + HOOK_PAD_BOTTOM : 0;
  return { ...block, size, lineHeight, height };
}

// Where everything goes on the 1080x1920 frame.
export function computeLayout(ctx, project) {
  const hook = layoutHook(ctx, project);
  const { clip, style } = project;
  const srcAspect = clip.width && clip.height ? clip.width / clip.height : 16 / 9;
  const aspect = CLIP_ASPECTS[clip.aspect] || srcAspect;
  let clipH = Math.round(OUTPUT.width / aspect);
  clipH = Math.min(clipH, OUTPUT.height - hook.height);
  clipH -= clipH % 2;
  const groupH = hook.height + clipH;
  const freeY = OUTPUT.height - groupH;
  const groupTop = Math.round(clamp(freeY / 2 + (style.layoutOffsetY || 0), 0, freeY));
  const clipBox = { x: 0, y: groupTop + hook.height, w: OUTPUT.width, h: clipH };
  return { hook, hookTop: groupTop, clipBox, crop: computeCrop(clip, clipBox) };
}

// Which part of the source frame fills the clip box ("cover" + zoom + pan).
export function computeCrop(clip, box) {
  const sw = clip.width || 1920;
  const sh = clip.height || 1080;
  const scale = Math.max(box.w / sw, box.h / sh) * (clip.zoom || 1);
  const cw = box.w / scale;
  const ch = box.h / scale;
  const sx = ((sw - cw) / 2) * (1 + (clip.offsetX || 0));
  const sy = ((sh - ch) / 2) * (1 + (clip.offsetY || 0));
  return { sx, sy, sw: cw, sh: ch, scale };
}

// Background + hook banner. Drawn once; the clip is placed on top of it.
export function drawBase(ctx, project, layout, emoji) {
  ctx.fillStyle = project.style.background;
  ctx.fillRect(0, 0, OUTPUT.width, OUTPUT.height);
  const { hook } = layout;
  if (!hook.lines.length) return;
  drawLines(
    ctx,
    hook,
    {
      weight: 800,
      centerX: OUTPUT.width / 2,
      top: layout.hookTop + HOOK_PAD_TOP,
      fill: project.style.hookColor,
      accentFill: project.style.accentColor,
    },
    emoji,
  );
}

// Lays out one caption. Returns its box on the frame so the exporter can
// render a small image instead of a full-frame one.
export function layoutCaption(ctx, project, layout, text) {
  const size = project.style.captionSize;
  ctx.font = font(800, size);
  const block = wrapWords(ctx, toWords([{ text, accent: false }]), size, CAPTION_MAX_WIDTH);
  const lineHeight = Math.round(size * 1.18);
  const pad = Math.ceil(size * 0.25);
  const width = Math.min(
    OUTPUT.width,
    Math.ceil(Math.max(0, ...block.lines.map((l) => l.width)) + pad * 2),
  );
  const height = block.lines.length * lineHeight + pad * 2;
  const x = Math.round((OUTPUT.width - width) / 2);
  const y = Math.round(layout.clipBox.y + CAPTION_TOP_GAP);
  return { ...block, size, lineHeight, pad, box: { x, y, w: width, h: height } };
}

// Draws a caption with its top-left at (originX, originY) = box position,
// or pass the box position itself to draw straight onto the frame.
export function drawCaption(ctx, cap, originX, originY, emoji) {
  drawLines(
    ctx,
    cap,
    {
      weight: 800,
      centerX: originX + cap.box.w / 2,
      top: originY + cap.pad,
      fill: '#ffffff',
      accentFill: '#ffffff',
      stroke: '#000000',
      strokeWidth: Math.max(4, cap.size * 0.15),
    },
    emoji,
  );
}

export function layoutWatermark(ctx, project, layout) {
  const size = 34;
  ctx.font = font(700, size);
  const text = project.watermark.text || '';
  const w = Math.ceil(ctx.measureText(text).width) + 8;
  const h = Math.ceil(size * 1.4);
  const m = 22;
  const cb = layout.clipBox;
  const pos = {
    'clip-bottom-left': [cb.x + m, cb.y + cb.h - h - m],
    'clip-bottom-right': [cb.x + cb.w - w - m, cb.y + cb.h - h - m],
    'clip-top-left': [cb.x + m, cb.y + m],
    'clip-top-right': [cb.x + cb.w - w - m, cb.y + m],
    'frame-bottom-center': [(OUTPUT.width - w) / 2, OUTPUT.height - h - 140],
  }[project.watermark.position] || [cb.x + m, cb.y + cb.h - h - m];
  return { text, size, box: { x: Math.round(pos[0]), y: Math.round(pos[1]), w, h } };
}

export function drawWatermark(ctx, project, wm, originX, originY) {
  ctx.save();
  ctx.globalAlpha = project.watermark.opacity;
  ctx.font = font(700, wm.size);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
  ctx.strokeText(wm.text, originX + 4, originY + wm.box.h / 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(wm.text, originX + 4, originY + wm.box.h / 2);
  ctx.restore();
}

// Which black-and-white effect (if any) is active at source time t.
export function activeEffect(project, t, type = 'bw') {
  return project.effects.find((e) => e.type === type && t >= e.start && t < e.end) || null;
}

export function activeCaptions(project, t) {
  return project.captions.filter((c) => t >= c.start && t < c.end);
}
