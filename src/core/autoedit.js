// AI auto edit: Claude watches a few frames, reads the word-timed transcript
// and the library catalog, and returns an edit plan. applyPlan() turns that
// plan into normal project data the user can change afterwards.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import { ffmpegPath } from './ffmpeg.js';
import { insertFromLibrary, newId, normalizeProject, trimRange, clamp } from './project.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';
export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (cheaper)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)' },
];

export const PlanSchema = z.object({
  summary: z.string().describe('One or two sentences: what happens in the clip and where the joke is.'),
  hook: z.string().describe('Banner title. Exactly one word wrapped in *stars*, then 1-2 emojis.'),
  captions: z
    .array(
      z.object({
        fromWord: z.number().describe('Index of the first transcript word in this caption'),
        toWord: z.number().describe('Index of the last transcript word in this caption'),
        text: z.string().describe('What the caption shows (may censor swears, use caps, or cut off with "-")'),
      }),
    )
    .describe('Captions in order, covering the spoken words. 1-4 words each.'),
  blackAndWhite: z
    .object({ start: z.number(), end: z.number() })
    .nullable()
    .describe('The punchline section that turns black and white, in clip seconds. null if none.'),
  punchIns: z
    .array(z.object({ start: z.number(), end: z.number(), strength: z.enum(['light', 'medium', 'hard']) }))
    .describe('Quick zoom punch-ins with a short camera shake, in clip seconds. Zero to two.'),
  memes: z.array(
    z.object({
      libraryId: z.string(),
      at: z.number().describe('Clip second where it starts'),
      duration: z.number().describe('Seconds it stays on screen'),
      style: z.enum(['cover', 'overlay']),
      pauseClip: z.boolean().describe('Cover memes only: freeze the clip while the meme plays, then carry on'),
      reason: z.string(),
    }),
  ),
  sounds: z.array(
    z.object({
      libraryId: z.string(),
      at: z.number(),
      reason: z.string(),
    }),
  ),
  trim: z
    .object({ start: z.number(), end: z.number() })
    .nullable()
    .describe('Suggested part of the clip to keep, in clip seconds, or null to keep it all.'),
});

const SYSTEM_PROMPT = `You edit short vertical meme videos for a YouTube Shorts page. The user finds a funny clip; you plan the edit in the page's house style. A person reviews and changes your plan in an editor afterwards, so make clear, confident choices.

House style (from the page's best videos):
- A white banner above the clip holds the hook title in bold black text. Examples: "Protect this pilot at all costs 😭💀", "Bro took that as a *challenge* 💀💔", "Bro *started* getting flashbacks 💀💔". The hook is 3 to 9 words in a deadpan narrator voice ("Bro…", "POV:", "When…", "Protect this … at all costs"). It sets up the situation without spoiling the punchline. Exactly one key word is wrapped in *stars*; that word is painted red. End with one or two emojis from 💀 😭 💔 🙏 😂 🥀 🤣 😳.
- Captions show only what is spoken, in short bursts of 1 to 4 words, synced to the speech, in reading order with no overlaps. Keep the speaker's words. Use caps when someone yells, censor strong swears with an asterisk (F*CK), and end a caption with "-" when the speaker is cut off.
- At the punchline the clip turns black and white and slightly darker. It usually starts at the exact moment things go wrong or the awkward silence begins, and runs to the end of the clip.
- Reaction memes from the page's own library are cut in at the punchline or right after a line lands: usually a 0.8 to 2 second "cover" cut, or a 1 to 3 second see-through "overlay" for a flashback or ghost effect. One to three memes per video; often a final reaction meme closes the video. Only use memes and sounds from the library catalog, matched by their tags and names, and only by their exact libraryId. If nothing fits, use none.
- Sound effects from the library land on the punchline or a reaction (zero to three).
- A punch-in is a fast zoom with a short shake that hits on the exact punchline word or a shocked face, usually 0.6 to 2 seconds. Use zero to two, "hard" only for the biggest moment.
- A cover meme can pause the clip (pauseClip true): the clip freezes, the meme plays, then the clip carries on from the same moment. Use it when the reaction should interrupt a line, for example right before someone answers. Overlay memes never pause.
- All times are in seconds of the original clip. Stay inside the part of the clip that is kept.

Caption mapping: the transcript lists each word as [index] start-end word. Every caption names the first and last word index it covers; captions must not skip or repeat words and must stay in order. If there is no speech, return no captions.`;

function framesAt(file, times) {
  return Promise.all(
    times.map(
      (t) =>
        new Promise((resolve, reject) => {
          const child = spawn(
            ffmpegPath(),
            ['-v', 'error', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=512:-2', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'],
            { windowsHide: true },
          );
          const chunks = [];
          child.stdout.on('data', (d) => chunks.push(d));
          child.on('error', reject);
          child.on('close', (code) => {
            const buf = Buffer.concat(chunks);
            resolve(code === 0 && buf.length ? { t, data: buf.toString('base64') } : null);
          });
        }),
    ),
  ).then((list) => list.filter(Boolean));
}

export function catalogFor(library) {
  const pick = (kind) =>
    library
      .filter((i) => i.kind === kind)
      .map((i) => ({
        libraryId: i.id,
        name: i.name,
        tags: i.tags,
        ...(i.media === 'image' ? { type: 'image' } : { seconds: Math.round(i.duration * 10) / 10 }),
        ...(kind === 'meme' && i.hasAudio ? { hasSound: true } : {}),
      }));
  return { memes: pick('meme'), sounds: pick('sound') };
}

export function transcriptText(words) {
  if (!words.length) return '(no speech detected)';
  return words.map((w, i) => `[${i}] ${w.start.toFixed(2)}-${w.end.toFixed(2)} ${w.text}`).join('\n');
}

export async function planEdit({ project, words, library, notes, apiKey, model, onStatus, baseURL }) {
  if (!apiKey) throw new Error('Add your Claude API key in Settings first.');
  const { start, end } = trimRange(project);
  const n = 8;
  const times = Array.from({ length: n }, (_, i) => start + ((i + 0.5) * (end - start)) / n);
  if (onStatus) onStatus('Looking at the clip…');
  const frames = await framesAt(project.clip.path, times);

  const content = [];
  for (const f of frames) {
    content.push({ type: 'text', text: `Frame at ${f.t.toFixed(1)}s:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: f.data } });
  }
  content.push({
    type: 'text',
    text: [
      `Clip length: ${project.clip.duration.toFixed(2)}s. Part kept right now: ${start.toFixed(2)}s to ${end.toFixed(2)}s.`,
      notes && notes.trim() ? `Notes from the editor about this clip: ${notes.trim()}` : 'No notes from the editor.',
      `Transcript (word timings):\n${transcriptText(words)}`,
      `Library catalog:\n${JSON.stringify(catalogFor(library), null, 1)}`,
      'Plan the edit.',
    ].join('\n\n'),
  });

  if (onStatus) onStatus('Claude is planning the edit…');
  const client = new Anthropic({ apiKey, maxRetries: 2, ...(baseURL ? { baseURL } : {}) });
  const response = await client.beta.messages.parse({
    model: model || DEFAULT_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    output_config: { effort: 'medium', format: betaZodOutputFormat(PlanSchema) },
    messages: [{ role: 'user', content }],
  });
  if (response.stop_reason === 'refusal') {
    throw new Error('Claude declined to edit this clip. Try another clip or add notes.');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('The answer was cut off. Try a shorter clip.');
  }
  if (!response.parsed_output) throw new Error('Claude did not return a usable plan. Please try again.');
  return { plan: response.parsed_output, usage: response.usage, model: response.model };
}

export function explainApiError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'The Claude API key was rejected. Check it in Settings.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'This API key is not allowed to use that model.';
  if (err instanceof Anthropic.RateLimitError) return 'Too many requests right now. Wait a minute and try again.';
  if (err instanceof Anthropic.BadRequestError) {
    if (/credit balance/i.test(err.message)) return 'The Claude account is out of credits.';
    return `Claude rejected the request: ${err.message}`;
  }
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach Claude. Check the internet connection.';
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status}: ${err.message}`;
  return err.message;
}

// Turns a plan into project data. Pure: returns a new project.
export function applyPlan(rawProject, plan, words, library) {
  const project = normalizeProject(JSON.parse(JSON.stringify(rawProject)));
  const dur = project.clip.duration || Infinity;
  const byId = new Map(library.map((i) => [i.id, i]));

  if (plan.trim && plan.trim.end - plan.trim.start > 1) {
    project.clip.trimStart = clamp(plan.trim.start, 0, dur);
    project.clip.trimEnd = clamp(plan.trim.end, project.clip.trimStart + 1, dur);
  }
  const { start, end } = trimRange(project);
  const inRange = (t) => clamp(t, start, end);

  if (plan.hook && plan.hook.trim()) project.hook.text = plan.hook.trim();

  // Captions: times come from the transcript, never from the model.
  const caps = [];
  for (const c of plan.captions || []) {
    if (!words.length) break;
    const a = clamp(Math.round(c.fromWord), 0, words.length - 1);
    const b = clamp(Math.round(c.toWord), a, words.length - 1);
    const text = (c.text || words.slice(a, b + 1).map((w) => w.text).join(' ')).trim();
    if (!text) continue;
    caps.push({ id: newId('cap'), start: words[a].start, end: Math.max(words[b].end, words[a].start + 0.25), text });
  }
  caps.sort((x, y) => x.start - y.start);
  for (let i = 0; i < caps.length - 1; i++) {
    const next = caps[i + 1];
    if (caps[i].end > next.start) caps[i].end = next.start;
    else if (next.start - caps[i].end < 0.35) caps[i].end = next.start; // no flicker between captions
  }
  project.captions = caps.filter((c) => c.end - c.start >= 0.05);

  project.effects = [];
  if (plan.blackAndWhite) {
    const s = inRange(plan.blackAndWhite.start);
    const e = inRange(plan.blackAndWhite.end);
    if (e - s >= 0.2) project.effects.push({ id: newId('fx'), type: 'bw', start: s, end: e, darken: 0.15 });
  }
  const STRENGTH = { light: [1.12, 0.35], medium: [1.25, 0.6], hard: [1.4, 0.9] };
  for (const z of (plan.punchIns || []).slice(0, 3)) {
    const s = inRange(z.start);
    const e = inRange(z.end);
    if (e - s < 0.2) continue;
    const [amount, shake] = STRENGTH[z.strength] || STRENGTH.medium;
    project.effects.push({ id: newId('fx'), type: 'zoom', start: s, end: e, amount, shake });
  }

  const inserts = [];
  const skipped = [];
  for (const m of plan.memes || []) {
    const item = byId.get(m.libraryId);
    if (!item || item.kind !== 'meme') {
      skipped.push(m.libraryId);
      continue;
    }
    const ins = insertFromLibrary(item, inRange(m.at), m.style === 'overlay' ? 'overlay' : 'cover');
    const pause = Boolean(m.pauseClip) && ins.mode === 'cover';
    const maxLen = item.media === 'image' ? 4 : item.duration;
    // a pausing meme freezes the clip, so it may run past the clip's end
    ins.duration = clamp(m.duration || ins.duration, 0.3, (pause ? maxLen : Math.min(maxLen, end - ins.at)) || 0.3);
    if (pause) ins.pauseClip = true;
    inserts.push(ins);
  }
  for (const s of plan.sounds || []) {
    const item = byId.get(s.libraryId);
    if (!item || item.kind !== 'sound') {
      skipped.push(s.libraryId);
      continue;
    }
    inserts.push(insertFromLibrary(item, inRange(s.at)));
  }
  project.inserts = inserts.sort((a, b) => a.at - b.at);
  return { project: normalizeProject(project), skipped };
}
