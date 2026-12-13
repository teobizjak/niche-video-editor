// Style presets: a saved look (banner colours, text sizes, caption style,
// watermark, clip shape) that can be applied to any project in one click.
import { defaultProject, normalizeProject, newId } from './project.js';

export const PRESET_FILE_VERSION = 1;

const STYLE_KEYS = Object.keys(defaultProject().style);
const WATERMARK_KEYS = Object.keys(defaultProject().watermark);

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

// Clean up a preset from disk or an imported file; fills gaps with defaults.
export function normalizePreset(input) {
  const p = input && typeof input === 'object' ? input : {};
  // run through normalizeProject so values get the same clamping as projects
  const proj = normalizeProject({ style: p.style, watermark: p.watermark, clip: { aspect: p.clip && p.clip.aspect } });
  return {
    id: typeof p.id === 'string' && p.id ? p.id : newId('preset'),
    name: String(p.name || 'My style').trim().slice(0, 60) || 'My style',
    style: pick(proj.style, STYLE_KEYS),
    watermark: pick(proj.watermark, WATERMARK_KEYS),
    clip: { aspect: proj.clip.aspect },
  };
}

export function presetFromProject(project, name, id) {
  return normalizePreset({ id, name, style: project.style, watermark: project.watermark, clip: { aspect: project.clip.aspect } });
}

// Returns a new project with the preset's look; content (clip, captions,
// memes, hook text, watermark text unless the preset has one) is kept.
export function applyPreset(project, preset) {
  const pr = normalizePreset(preset);
  return normalizeProject({
    ...project,
    style: { ...project.style, ...pr.style },
    watermark: { ...project.watermark, ...pr.watermark },
    clip: { ...project.clip, aspect: pr.clip.aspect },
  });
}

// Does the project currently look exactly like this preset?
export function matchesPreset(project, preset) {
  const a = presetFromProject(project, preset.name, preset.id);
  const b = normalizePreset(preset);
  return JSON.stringify([a.style, a.watermark, a.clip]) === JSON.stringify([b.style, b.watermark, b.clip]);
}

export const BUILT_IN_PRESETS = [
  normalizePreset({ id: 'builtin-classic', name: 'Classic (white banner)' }),
  normalizePreset({
    id: 'builtin-dark',
    name: 'Dark banner',
    style: { background: '#0e0e10', hookColor: '#ffffff', accentColor: '#ffd400' },
  }),
  normalizePreset({
    id: 'builtin-big',
    name: 'Big captions, no pop',
    style: { captionSize: 66, hookMaxSize: 92, captionAnim: 'none' },
  }),
];

export const isBuiltIn = (id) => String(id).startsWith('builtin-');

// What gets written to a .nvestyle file.
export function presetsToFile(presets) {
  return { type: 'niche-video-editor-styles', version: PRESET_FILE_VERSION, presets: presets.map(normalizePreset) };
}

export function presetsFromFile(json) {
  const list = Array.isArray(json) ? json : json && Array.isArray(json.presets) ? json.presets : json && json.style ? [json] : null;
  if (!list) throw new Error('This file has no style presets in it.');
  return list.map((p) => ({ ...normalizePreset(p), id: newId('preset') }));
}
