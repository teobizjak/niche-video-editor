import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProject } from '../src/core/project.js';
import {
  presetFromProject,
  applyPreset,
  matchesPreset,
  presetsToFile,
  presetsFromFile,
  normalizePreset,
  BUILT_IN_PRESETS,
} from '../src/core/presets.js';

const project = () =>
  normalizeProject({
    clip: { path: '/x.mp4', duration: 10, aspect: '1:1', zoom: 1.5 },
    hook: { text: 'Bro *what* 💀' },
    captions: [{ start: 1, end: 2, text: 'hi' }],
    watermark: { enabled: true, text: '@page' },
    style: { background: '#000000', captionSize: 70 },
  });

test('a preset keeps the look and leaves the content alone', () => {
  const p = project();
  const preset = presetFromProject(p, 'Mine');
  assert.equal(preset.style.background, '#000000');
  assert.equal(preset.watermark.text, '@page');
  assert.equal(preset.clip.aspect, '1:1');
  assert.equal(preset.clip.zoom, undefined, 'per-clip framing is not part of a preset');

  const other = applyPreset(normalizeProject({ clip: { path: '/y.mp4', zoom: 2 }, hook: { text: 'Other' } }), preset);
  assert.equal(other.style.background, '#000000');
  assert.equal(other.style.captionSize, 70);
  assert.equal(other.clip.aspect, '1:1');
  assert.equal(other.clip.zoom, 2);
  assert.equal(other.clip.path, '/y.mp4');
  assert.equal(other.hook.text, 'Other');
  assert.ok(matchesPreset(other, preset));
  other.style.captionSize = 50;
  assert.ok(!matchesPreset(other, preset));
});

test('presets are cleaned up: bad values clamped, missing ones filled', () => {
  const p = normalizePreset({ name: '  ', style: { captionAnim: 'spin' }, watermark: { opacity: 7, position: 'moon' }, clip: { aspect: '99:1' } });
  assert.equal(p.name, 'My style');
  assert.equal(p.style.captionAnim, 'pop');
  assert.equal(p.watermark.opacity, 1);
  assert.equal(p.watermark.position, 'clip-bottom-left');
  assert.equal(p.clip.aspect, '5:4');
  assert.equal(p.style.background, '#ffffff');
});

test('preset files round trip and get fresh ids', () => {
  const p = presetFromProject(project(), 'Shared');
  const file = JSON.parse(JSON.stringify(presetsToFile([p])));
  const back = presetsFromFile(file);
  assert.equal(back.length, 1);
  assert.equal(back[0].name, 'Shared');
  assert.notEqual(back[0].id, p.id);
  assert.deepEqual(back[0].style, p.style);
  assert.throws(() => presetsFromFile({ hello: 1 }), /no style presets/);
});

test('built-in presets are valid', () => {
  assert.equal(BUILT_IN_PRESETS[0].style.background, '#ffffff');
  for (const p of BUILT_IN_PRESETS) assert.deepEqual(normalizePreset(p), p);
});
