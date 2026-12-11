import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library, guessNameAndTags, kindForFile, normalizeTags } from '../src/core/library.js';
import { insertFromLibrary, normalizeProject } from '../src/core/project.js';
import { renderProject } from '../src/core/render.js';
import { ffmpegPath, probe, run } from '../src/core/ffmpeg.js';

test('names and tags guessed from file names', () => {
  assert.deepEqual(guessNameAndTags('C:/x/vine-boom_sound (1).mp3'), { name: 'vine boom sound', tags: ['vine', 'boom'] });
  assert.equal(kindForFile('a.MP3'), 'sound');
  assert.equal(kindForFile('a.gif'), 'meme');
  assert.equal(kindForFile('a.txt'), null);
  assert.deepEqual(normalizeTags(' Shock, sad,shock ,'), ['shock', 'sad']);
});

test('library import, tag, insert, render with memes and sounds', { timeout: 180000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-lib-'));
  const ff = ffmpegPath();
  const clip = path.join(dir, 'clip.mp4');
  const memeVid = path.join(dir, 'shock face.mp4');
  const memeImg = path.join(dir, 'skull.png');
  const sound = path.join(dir, 'vine boom.mp3');
  await run(ff, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
  await run(ff, ['-y', '-f', 'lavfi', '-i', 'testsrc=s=640x480:r=30:d=2', '-f', 'lavfi', '-i', 'sine=f=880:d=2', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', memeVid]);
  await run(ff, ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=300x300', '-frames:v', '1', memeImg]);
  await run(ff, ['-y', '-f', 'lavfi', '-i', 'sine=f=150:d=1', sound]);

  const lib = await new Library(path.join(dir, 'lib')).load();
  const r = await lib.importFiles([memeVid, memeImg, sound, path.join(dir, 'nope.txt')]);
  assert.equal(r.added.length, 3);
  assert.equal(r.skipped.length, 1);
  const [vid, img, snd] = r.added;
  assert.equal(vid.media, 'video');
  assert.equal(img.media, 'image');
  assert.equal(snd.kind, 'sound');
  await lib.update(vid.id, { tags: 'shock, scream' });

  // Reload from disk to make sure it persisted.
  const lib2 = await new Library(path.join(dir, 'lib')).load();
  assert.deepEqual(lib2.get(vid.id).tags, ['shock', 'scream']);
  assert.ok(lib2.allTags().some((t) => t.tag === 'scream' && t.count === 1));

  const project = normalizeProject({
    clip: { path: clip },
    hook: { text: 'Bro *started* getting flashbacks 💀' },
    inserts: [
      insertFromLibrary(lib2.get(vid.id), 1),
      insertFromLibrary(lib2.get(img.id), 2.5, 'overlay'),
      insertFromLibrary(lib2.get(snd.id), 0.5),
    ],
  });
  assert.equal(project.inserts[1].muteClip, true, 'a meme with sound mutes the clip by default');
  const out = path.join(dir, 'out.mp4');
  await renderProject(project, out);
  const info = await probe(out);
  assert.equal(info.width, 1080);
  assert.ok(info.hasAudio);
  assert.ok(Math.abs(info.duration - 4) < 0.2, `duration ${info.duration}`);

  await lib2.remove(img.id);
  assert.equal(lib2.items.length, 2);
  await fs.rm(dir, { recursive: true, force: true });
});

test('a clip without sound still exports with memes', { timeout: 120000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-silent-'));
  const clip = path.join(dir, 'silent.mp4');
  await run(ffmpegPath(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
  const out = path.join(dir, 'out.mp4');
  await renderProject({ clip: { path: clip }, hook: { text: 'test' } }, out);
  const info = await probe(out);
  assert.ok(info.hasAudio, 'silent track is added so uploads behave');
  await fs.rm(dir, { recursive: true, force: true });
});
