import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findTrending, importSuggestion } from '../src/core/trending.js';
import { Library } from '../src/core/library.js';
import { ffmpegPath, probe } from '../src/core/ffmpeg.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function fakeClaude(responses) {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      const body = JSON.parse(data);
      bodies.push(body);
      const next = responses[bodies.length - 1];
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: body.model,
        content: next.content, stop_reason: next.stop_reason || 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }));
    });
  });
  return { server, bodies };
}

test('findTrending: web search (with a paused turn), then a structured list', async () => {
  const list = {
    items: [
      { kind: 'sound', name: 'Vine boom', tags: ['Boom', 'shock'], searchQuery: 'vine boom sound effect', seconds: 1.5, why: 'evergreen' },
      { kind: 'meme', name: 'Speed hand over mouth', tags: ['shock'], searchQuery: 'speed shocked meme green screen', seconds: 2, why: 'everywhere this month' },
      { kind: 'sound', name: 'Bruh', tags: ['awkward'], searchQuery: 'bruh sound effect', seconds: 1, why: 'old' },
    ],
  };
  const { server, bodies } = fakeClaude([
    { content: [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'trending meme sounds' } }], stop_reason: 'pause_turn' },
    { content: [{ type: 'text', text: 'Notes: Vine boom, Speed hand over mouth, Bruh...' }] },
    { content: [{ type: 'text', text: JSON.stringify(list) }] },
  ]);
  await new Promise((r) => server.listen(0, r));
  try {
    const items = await findTrending({
      apiKey: 'k', memes: 4, sounds: 4, existing: ['Bruh'],
      baseURL: `http://127.0.0.1:${server.address().port}`,
    });
    assert.equal(bodies.length, 3);
    assert.equal(bodies[0].tools[0].type, 'web_search_20260318');
    assert.equal(bodies[1].messages.length, 2, 'paused turn is sent back to resume');
    assert.equal(bodies[2].output_config.format.type, 'json_schema');
    assert.match(bodies[2].messages[0].content, /Notes: Vine boom/);
    assert.deepEqual(items.map((i) => i.name), ['Vine boom', 'Speed hand over mouth'], 'existing "Bruh" is dropped');
    assert.deepEqual(items[0].tags, ['boom', 'shock']);
  } finally {
    server.close();
  }
});

test('importSuggestion downloads, trims and tags into the library', { timeout: 120000 }, async () => {
  process.env.NVE_TEST_FFMPEG = ffmpegPath();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nve-trend-'));
  const lib = await new Library(path.join(dir, 'lib')).load();
  const ytdlp = path.join(here, 'fixtures/fake-ytdlp.mjs');
  const sound = await importSuggestion(
    { kind: 'sound', name: 'Vine boom', tags: ['boom', 'shock'], searchQuery: 'vine boom sound effect', seconds: 1.5, why: 'x' },
    { ytdlp, library: lib, workDir: path.join(dir, 'work') },
  );
  assert.equal(sound.kind, 'sound');
  assert.equal(sound.name, 'Vine boom');
  assert.deepEqual(sound.tags, ['boom', 'shock']);
  assert.ok(sound.duration > 1.2 && sound.duration < 1.7, `trimmed to 1.5s, got ${sound.duration}`);
  assert.equal(sound.source.url, 'https://youtube.example/watch?v=x');

  const meme = await importSuggestion(
    { kind: 'meme', name: 'Shocked face', tags: ['shock'], searchQuery: 'shocked meme green screen', seconds: 2.5, why: 'x' },
    { ytdlp, library: lib, workDir: path.join(dir, 'work') },
  );
  const info = await probe(meme.path);
  assert.equal(info.width, 720);
  assert.ok(Math.abs(info.duration - 2.5) < 0.2);
  assert.ok(meme.thumb);

  await assert.rejects(
    importSuggestion({ kind: 'meme', name: 'X', tags: [], searchQuery: 'nothing here', seconds: 2, why: '' }, { ytdlp, library: lib, workDir: path.join(dir, 'work') }),
    /No short video found/,
  );
  const left = await fs.readdir(path.join(dir, 'work'));
  assert.deepEqual(left, [], 'temporary downloads are cleaned up');
  await fs.rm(dir, { recursive: true, force: true });
});
