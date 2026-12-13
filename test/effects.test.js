import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeProject } from '../src/core/project.js';
import { buildTimeMap, zoomState, popScale, POP_TIME } from '../src/core/timeline.js';
import { renderProject } from '../src/core/render.js';
import { ffmpegPath, probe, run } from '../src/core/ffmpeg.js';

test('effects normalize: zoom values clamped, unknown types dropped', () => {
  const p = normalizeProject({
    clip: { path: '/x.mp4', duration: 10 },
    effects: [
      { type: 'zoom', start: 2, end: 2, amount: 9, shake: -1 },
      { type: 'bw', start: 1, end: 3 },
      { type: 'sparkles', start: 1, end: 2 },
    ],
    style: { captionAnim: 'wobble' },
  });
  const zoom = p.effects.find((e) => e.type === 'zoom');
  assert.equal(zoom.amount, 1.8);
  assert.equal(zoom.shake, 0);
  assert.ok(zoom.end > zoom.start);
  assert.equal(p.effects.length, 2);
  assert.equal(p.style.captionAnim, 'pop');
});

test('time map: a pausing meme lengthens the video and shifts later times', () => {
  const p = normalizeProject({
    clip: { path: '/x.mp4', duration: 10, trimStart: 1, trimEnd: 9 },
    inserts: [
      { kind: 'meme', media: 'video', path: '/m.mp4', at: 4, duration: 2, mode: 'cover', pauseClip: true },
      { kind: 'meme', media: 'video', path: '/m.mp4', at: 6, duration: 1, mode: 'overlay', pauseClip: true },
    ],
  });
  const map = buildTimeMap(p);
  assert.equal(map.length, 10, '8 s kept + 2 s pause (overlay memes never pause)');
  assert.equal(map.toOut(1), 0);
  assert.equal(map.toOut(3), 2);
  assert.equal(map.toOut(5), 6);
});

test('punch-in zooms in fast, shakes, and stays inside the frame', () => {
  const fx = { start: 0, end: 2, amount: 1.3, shake: 1 };
  assert.equal(zoomState(fx, 0).z, 1);
  const mid = zoomState(fx, 0.2);
  assert.ok(Math.abs(mid.z - 1.3) < 1e-9);
  const room = (1 - 1 / mid.z) / 2;
  for (let u = 0; u < 2; u += 0.01) {
    const s = zoomState(fx, u);
    assert.ok(Math.abs(s.dx) <= room + 1e-9 && Math.abs(s.dy) <= room + 1e-9);
  }
  assert.equal(Math.abs(zoomState({ ...fx, shake: 0 }, 0.3).dx), 0);
});

test('caption pop starts small, overshoots, then settles', () => {
  assert.ok(popScale(0) < 0.8);
  assert.ok(popScale(POP_TIME / 2) > 1);
  assert.equal(popScale(POP_TIME), 1);
  assert.equal(popScale(5), 1);
});

test('export with punch-in, pop captions and a pausing meme', { timeout: 180000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-fx-'));
  const src = path.join(dir, 'src.mp4');
  const meme = path.join(dir, 'meme.mp4');
  await run(ffmpegPath(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  await run(ffmpegPath(), ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x480:r=30:d=1.5', '-f', 'lavfi', '-i', 'sine=f=880:d=1.5', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', meme]);
  const out = path.join(dir, 'out.mp4');
  await renderProject(
    {
      clip: { path: src },
      hook: { text: 'Bro *paused* 💀' },
      captions: [{ start: 0.2, end: 1.2, text: 'Wait what' }],
      effects: [{ type: 'zoom', start: 1.5, end: 2.5, amount: 1.3, shake: 1 }],
      style: { captionAnim: 'pop' },
      inserts: [{ kind: 'meme', media: 'video', path: meme, at: 1, duration: 1, mode: 'cover', pauseClip: true, hasAudio: true, mediaDuration: 1.5 }],
    },
    out,
  );
  const info = await probe(out);
  assert.equal(info.width, 1080);
  assert.ok(info.hasAudio);
  assert.ok(Math.abs(info.duration - 4) < 0.2, `duration ${info.duration} should be 3 s clip + 1 s pause`);
  await fs.rm(dir, { recursive: true, force: true });
});
