import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyPlan, planEdit, catalogFor, transcriptText } from '../src/core/autoedit.js';
import { cleanWords } from '../src/core/transcribe.js';
import { normalizeProject } from '../src/core/project.js';
import { ffmpegPath, run } from '../src/core/ffmpeg.js';

const words = [
  { text: 'Hello', start: 0.2, end: 0.5 },
  { text: 'students!', start: 0.5, end: 1.0 },
  { text: 'Welcome', start: 1.2, end: 1.5 },
  { text: 'to', start: 1.5, end: 1.6 },
  { text: 'art', start: 1.6, end: 1.8 },
  { text: 'class!', start: 1.8, end: 2.3 },
];
const library = [
  { id: 'm1', kind: 'meme', media: 'video', name: 'shock face', tags: ['shock'], duration: 2, hasAudio: true, path: '/lib/m1.mp4' },
  { id: 'm2', kind: 'meme', media: 'image', name: 'skull', tags: ['dead'], duration: 0, hasAudio: false, path: '/lib/m2.png' },
  { id: 's1', kind: 'sound', media: 'audio', name: 'vine boom', tags: ['boom'], duration: 1, hasAudio: true, path: '/lib/s1.mp3' },
];
const plan = {
  summary: 'Teacher says there are no wrong answers; a student proves her wrong.',
  hook: 'Bro took that as a *challenge* 💀💔',
  captions: [
    { fromWord: 0, toWord: 1, text: 'Hello students!' },
    { fromWord: 2, toWord: 5, text: 'Welcome to Art Class!' },
  ],
  blackAndWhite: { start: 2.0, end: 99 },
  punchIns: [{ start: 2.2, end: 3.2, strength: 'hard' }, { start: 3.9, end: 3.95, strength: 'light' }],
  memes: [
    { libraryId: 'm1', at: 2.5, duration: 5, style: 'cover', pauseClip: false, reason: 'reaction' },
    { libraryId: 'm2', at: 1.5, duration: 3, style: 'overlay', pauseClip: true, reason: 'overlay never pauses' },
    { libraryId: 'nope', at: 1, duration: 1, style: 'cover', pauseClip: false, reason: 'made up' },
  ],
  sounds: [{ libraryId: 's1', at: 2.4, reason: 'punch' }],
  trim: null,
};

test('whisper chunks become clean words in source time', () => {
  assert.deepEqual(cleanWords([{ text: ' Hi', timestamp: [0, 0.4] }, { text: ' ', timestamp: [0.4, 0.5] }, { text: ' there.', timestamp: [0.5, null] }], 2), [
    { text: 'Hi', start: 2, end: 2.4 },
    { text: 'there.', start: 2.5, end: 2.8 },
  ]);
});

test('catalog and transcript text for the prompt', () => {
  const c = catalogFor(library);
  assert.equal(c.memes.length, 2);
  assert.equal(c.sounds[0].libraryId, 's1');
  assert.equal(c.memes[1].type, 'image');
  assert.match(transcriptText(words), /\[5\] 1\.80-2\.30 class!/);
});

test('applyPlan: captions take transcript times, unknown ids are dropped, values clamped', () => {
  const project = normalizeProject({ clip: { path: '/x.mp4', duration: 4, width: 1280, height: 720 } });
  const { project: p, skipped } = applyPlan(project, plan, words, library);
  assert.equal(p.hook.text, 'Bro took that as a *challenge* 💀💔');
  assert.equal(p.captions.length, 2);
  assert.equal(p.captions[0].start, 0.2);
  assert.equal(p.captions[0].end, 1.2, 'small gap closed so captions do not flicker');
  assert.equal(p.captions[1].end, 2.3);
  assert.deepEqual([p.effects[0].start, p.effects[0].end], [2, 4]);
  assert.deepEqual(skipped, ['nope']);
  const meme = p.inserts.find((i) => i.libId === 'm1');
  assert.equal(meme.duration, 1.5, 'clamped to the end of the clip');
  const zooms = p.effects.filter((e) => e.type === 'zoom');
  assert.equal(zooms.length, 1, 'too-short punch-in dropped');
  assert.deepEqual([zooms[0].start, zooms[0].end, zooms[0].amount], [2.2, 3.2, 1.4]);
  assert.ok(!p.inserts.some((i) => i.pauseClip), 'overlay memes never pause the clip');
  assert.equal(p.inserts.filter((i) => i.kind === 'sound').length, 1);
});

test('planEdit sends frames, transcript and catalog, and parses the plan', { timeout: 60000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-ai-'));
  const clip = path.join(dir, 'clip.mp4');
  await run(ffmpegPath(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
  let body = null;
  let headers = null;
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      body = JSON.parse(data);
      headers = req.headers;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: body.model,
        content: [{ type: 'text', text: JSON.stringify(plan) }],
        stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }));
    });
  });
  await new Promise((r) => server.listen(0, r));
  try {
    const project = normalizeProject({ clip: { path: clip, duration: 4, width: 640, height: 360 } });
    const r = await planEdit({
      project, words, library, notes: 'teacher gets roasted', apiKey: 'test-key',
      baseURL: `http://127.0.0.1:${server.address().port}`,
    });
    assert.equal(r.plan.hook, plan.hook);
    assert.equal(body.model, 'claude-opus-5-5');
    assert.equal(body.fallbacks, 'default');
    assert.match(headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.equal(body.output_config.format.type, 'json_schema');
    assert.equal(body.output_config.effort, 'medium');
    const blocks = body.messages[0].content;
    assert.equal(blocks.filter((b) => b.type === 'image').length, 8);
    const text = blocks.at(-1).text;
    assert.match(text, /teacher gets roasted/);
    assert.match(text, /"libraryId": "m1"/);
    assert.match(text, /\[0\] 0\.20-0\.50 Hello/);
  } finally {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
