import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseHook, parseSrt, normalizeProject, trimRange } from '../src/core/project.js';
import { emojiFileName, isEmoji, computeCrop } from '../src/core/draw.js';
import { renderProject } from '../src/core/render.js';
import { ffmpegPath, probe, run } from '../src/core/ffmpeg.js';

test('hook: *word* becomes the accent run', () => {
  assert.deepEqual(parseHook('Bro took that as a *challenge* 💀'), [
    { text: 'Bro took that as a ', accent: false },
    { text: 'challenge', accent: true },
    { text: ' 💀', accent: false },
  ]);
});

test('emoji file names match twemoji', () => {
  assert.equal(emojiFileName('💀'), '1f480');
  assert.equal(emojiFileName('❤️'), '2764');
  assert.equal(emojiFileName('❤️‍🔥'), '2764-fe0f-200d-1f525');
  assert.ok(isEmoji('😭'));
  assert.ok(!isEmoji('a'));
});

test('srt import', () => {
  const caps = parseSrt('1\n00:00:01,000 --> 00:00:02,500\nHello students!\n\n2\n00:00:02,500 --> 00:00:03,000\nNOOOO\n');
  assert.equal(caps.length, 2);
  assert.equal(caps[0].start, 1);
  assert.equal(caps[0].end, 2.5);
  assert.equal(caps[1].text, 'NOOOO');
});

test('normalize fills defaults and clamps', () => {
  const p = normalizeProject({ clip: { zoom: 99, aspect: 'nope' }, effects: [{ type: 'bw', start: 2, end: 1 }] });
  assert.equal(p.clip.zoom, 4);
  assert.equal(p.clip.aspect, '5:4');
  assert.equal(p.effects[0].end, 2.05, 'an effect is at least 0.05 s long');
  assert.equal(p.watermark.enabled, false);
});

test('trim range', () => {
  const p = normalizeProject({ clip: { duration: 10, trimStart: 2, trimEnd: 0 } });
  assert.deepEqual(trimRange(p), { start: 2, end: 10, length: 8 });
});

test('crop covers the box and pans inside the frame', () => {
  const c = computeCrop({ width: 1920, height: 1080, zoom: 1, offsetX: 1, offsetY: 0 }, { w: 1080, h: 864 });
  assert.ok(c.sx + c.sw <= 1920 + 1e-6);
  assert.ok(Math.abs(c.sh - 1080) < 1e-6);
});

test('renders a short end to end', { timeout: 120000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-test-'));
  const src = path.join(dir, 'src.mp4');
  await run(ffmpegPath(), [
    '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=3',
    '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src,
  ]);
  const out = path.join(dir, 'out.mp4');
  await renderProject(
    {
      clip: { path: src, trimStart: 0.5, trimEnd: 2.5 },
      hook: { text: 'Bro started *getting* flashbacks 💀💔' },
      captions: [{ start: 0.6, end: 1.5, text: 'Nah man 😭' }],
      effects: [{ type: 'bw', start: 1.5, end: 2.5, darken: 0.2 }],
      watermark: { enabled: true, text: '@test' },
    },
    out,
  );
  const info = await probe(out);
  assert.equal(info.width, 1080);
  assert.equal(info.height, 1920);
  assert.ok(info.hasAudio);
  assert.ok(Math.abs(info.duration - 2) < 0.2, `duration ${info.duration}`);
  await fs.rm(dir, { recursive: true, force: true });
});
