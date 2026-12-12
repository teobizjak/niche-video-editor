// "Get trending": Claude searches the web for the reaction memes and meme
// sounds that are popular right now, then the app downloads short versions
// with yt-dlp, trims them and adds them to the library with tags.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MODEL } from './autoedit.js';
import { downloadFirstMatch, trimMedia } from './ytdlp.js';
import { normalizeTags } from './library.js';

export const MOOD_TAGS = [
  'shock', 'scream', 'sad', 'cry', 'awkward', 'cringe', 'laugh', 'prayer', 'flashback',
  'dramatic', 'suspense', 'confused', 'angry', 'fail', 'win', 'stare', 'silence', 'ending', 'boom', 'wow',
];

export const TrendingSchema = z.object({
  items: z.array(
    z.object({
      kind: z.enum(['meme', 'sound']),
      name: z.string().describe('Short, well-known name, e.g. "Vine boom" or "Speed hand over mouth"'),
      tags: z.array(z.string()).describe('2-5 lowercase mood tags'),
      searchQuery: z.string().describe('YouTube search that finds a short clean copy'),
      seconds: z.number().describe('How long the trimmed clip should be'),
      why: z.string().describe('One short line: where it is trending or how it is used'),
    }),
  ),
});

function researchPrompt({ memes, sounds, existing, focus }) {
  return `Find the reaction memes and meme sound effects that are popular RIGHT NOW (the last few weeks) in short-form meme edits on YouTube Shorts, TikTok and Instagram Reels. Search the web; prefer recent sources such as trend roundups, Know Your Meme, and creator posts.

The page makes edits like "Bro took that as a challenge 💀" and "Protect this pilot at all costs 😭": a funny found clip, word captions, a black-and-white punchline, and short reaction memes (black and white, a second or two) and sound effects cut in at the punchline.

I need up to ${memes} reaction memes (short video reactions that work as a 1-3 second cutaway) and up to ${sounds} sound effects or short audio stings. Mix currently viral ones with evergreen staples that are still used a lot. ${focus ? `Extra focus from the editor: ${focus}.` : ''}

Skip anything already in the library: ${existing.length ? existing.join('; ') : '(library is empty)'}.

For each one give: its common name, whether it is a meme or a sound, 2-5 mood tags (prefer: ${MOOD_TAGS.join(', ')}), a YouTube search query that will find a SHORT clean copy (for memes add "meme green screen" or "meme template"; for sounds add "sound effect"), how many seconds the trimmed clip should be (sounds 1-4, memes 1.5-4), and one short line on why or where it is trending.`;
}

async function runResearch(client, model, prompt, onStatus) {
  const messages = [{ role: 'user', content: prompt }];
  let container;
  let response;
  for (let i = 0; i < 5; i++) {
    response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 6 }],
      messages,
      ...(container ? { container } : {}),
    });
    if (response.container && response.container.id) container = response.container.id;
    if (response.stop_reason !== 'pause_turn') break;
    if (onStatus) onStatus('Still searching…');
    messages.push({ role: 'assistant', content: response.content });
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude declined this search.');
  const text = response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  if (!text.trim()) throw new Error('The web search came back empty. Try again in a minute.');
  return text;
}

export async function findTrending({ apiKey, model, memes = 8, sounds = 8, existing = [], focus = '', onStatus, baseURL }) {
  if (!apiKey) throw new Error('Add the Claude API key in Settings first.');
  const client = new Anthropic({ apiKey, maxRetries: 2, ...(baseURL ? { baseURL } : {}) });
  const useModel = model || DEFAULT_MODEL;
  if (onStatus) onStatus('Searching the web for what is trending…');
  const notes = await runResearch(client, useModel, researchPrompt({ memes, sounds, existing, focus }), onStatus);

  if (onStatus) onStatus('Making the list…');
  const response = await client.beta.messages.parse({
    model: useModel,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: betaZodOutputFormat(TrendingSchema) },
    messages: [
      {
        role: 'user',
        content: `Turn these research notes into the list. Keep at most ${memes} memes and ${sounds} sounds, drop anything already in the library (${existing.join('; ') || 'none'}), and keep the order from most to least popular.\n\n${notes}`,
      },
    ],
  });
  if (!response.parsed_output) throw new Error('Could not read the trending list. Try again.');
  const seen = new Set(existing.map((n) => n.toLowerCase()));
  return response.parsed_output.items
    .filter((it) => it.name && it.searchQuery && !seen.has(it.name.toLowerCase()))
    .map((it, i) => ({ ...it, id: `t${i}`, tags: normalizeTags(it.tags).slice(0, 6) }));
}

// Downloads, trims and imports one suggestion. Returns the library item.
export async function importSuggestion(item, { ytdlp, library, workDir, signal }) {
  const dl = await downloadFirstMatch(ytdlp, item.searchQuery, { kind: item.kind, dir: workDir, signal });
  const safe = item.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'item';
  const out = path.join(workDir, `${safe}.${item.kind === 'sound' ? 'mp3' : 'mp4'}`);
  try {
    await trimMedia(dl.file, out, { kind: item.kind, seconds: item.seconds });
    const res = await library.importFiles(
      [{ path: out, name: item.name, tags: item.tags, kind: item.kind, source: { url: dl.url, title: dl.title, why: item.why } }],
    );
    if (!res.added.length) throw new Error(res.skipped[0] ? res.skipped[0].reason : 'Import failed');
    return res.added[0];
  } finally {
    await fs.rm(dl.file, { force: true });
    await fs.rm(out, { force: true });
  }
}
