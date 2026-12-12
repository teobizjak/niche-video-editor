// The meme and sound library: a folder of media files plus library.json,
// which holds each item's name, kind and tags. Tags are what the AI auto
// edit (step 3) uses to pick the right meme for a moment.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { ffmpegPath, ffprobePath, probe, run } from './ffmpeg.js';

export const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'gif'];
export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp'];
export const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'];

const INDEX = 'library.json';
const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'meme', 'sound', 'sfx', 'effect', 'video', 'final', 'copy', 'mp4', 'hd']);

export function extOf(file) {
  return path.extname(file).slice(1).toLowerCase();
}

export function kindForFile(file) {
  const ext = extOf(file);
  if (AUDIO_EXT.includes(ext)) return 'sound';
  if (IMAGE_EXT.includes(ext) || VIDEO_EXT.includes(ext)) return 'meme';
  return null;
}

// "vine-boom_sound (1).mp3" -> name "vine boom sound", tags ["vine", "boom"]
export function guessNameAndTags(file) {
  const base = path.basename(file, path.extname(file));
  const name = base
    .replace(/\(\d+\)/g, '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tags = [
    ...new Set(
      name
        .toLowerCase()
        .split(' ')
        .filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)),
    ),
  ].slice(0, 6);
  return { name: name || 'Untitled', tags };
}

export function normalizeTags(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
}

export class Library {
  constructor(dir) {
    this.dir = dir;
    this.items = [];
  }

  get mediaDir() {
    return path.join(this.dir, 'media');
  }

  get thumbDir() {
    return path.join(this.dir, 'thumbs');
  }

  async load() {
    await fs.mkdir(this.mediaDir, { recursive: true });
    await fs.mkdir(this.thumbDir, { recursive: true });
    try {
      const data = JSON.parse(await fs.readFile(path.join(this.dir, INDEX), 'utf8'));
      this.items = Array.isArray(data.items) ? data.items : [];
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`library.json could not be read: ${err.message}`);
      this.items = [];
    }
    return this;
  }

  async save() {
    const tmp = path.join(this.dir, `${INDEX}.tmp`);
    await fs.writeFile(tmp, JSON.stringify({ version: 1, items: this.items }, null, 2), 'utf8');
    await fs.rename(tmp, path.join(this.dir, INDEX));
  }

  // Items with absolute paths, ready for the UI and the renderer.
  list() {
    return this.items.map((it) => this.resolve(it));
  }

  resolve(it) {
    return {
      ...it,
      path: path.join(this.mediaDir, it.file),
      thumb: it.thumb ? path.join(this.thumbDir, it.thumb) : null,
    };
  }

  get(id) {
    const it = this.items.find((i) => i.id === id);
    return it ? this.resolve(it) : null;
  }

  allTags() {
    const counts = new Map();
    for (const it of this.items) for (const t of it.tags) counts.set(t, (counts.get(t) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
  }

  // Copies files into the library. Returns { added, skipped }.
  async importFiles(files, { kind: forcedKind } = {}) {
    const added = [];
    const skipped = [];
    for (const entry of files) {
      // An entry is a path, or { path, name, tags, kind, source } from "Get trending".
      const meta = typeof entry === 'string' ? {} : entry;
      const src = typeof entry === 'string' ? entry : entry.path;
      const kind = meta.kind || forcedKind || kindForFile(src);
      if (!kind) {
        skipped.push({ file: src, reason: 'Not a video, image or sound file' });
        continue;
      }
      try {
        added.push(await this.#importOne(src, kind, meta));
      } catch (err) {
        skipped.push({ file: src, reason: err.message });
      }
    }
    if (added.length) await this.save();
    return { added: added.map((i) => this.resolve(i)), skipped };
  }

  async #importOne(src, kind, meta = {}) {
    const id = crypto.randomUUID().slice(0, 8);
    const ext = extOf(src);
    const guess = guessNameAndTags(src);
    const name = meta.name || guess.name;
    const tags = meta.tags ? normalizeTags(meta.tags) : guess.tags;
    const file = `${id}.${ext}`;
    const dest = path.join(this.mediaDir, file);
    await fs.copyFile(src, dest);
    const isImage = IMAGE_EXT.includes(ext);
    let info = { width: 0, height: 0, duration: 0, hasAudio: kind === 'sound' };
    try {
      if (kind === 'sound') {
        info = { ...info, ...(await probeAudio(dest)) };
      } else {
        info = await probe(dest);
      }
    } catch (err) {
      await fs.rm(dest, { force: true });
      throw new Error(`Could not read the file (${err.message.split('\n')[0]})`);
    }
    let thumb = null;
    if (kind === 'meme') {
      thumb = `${id}.jpg`;
      const at = isImage ? 0 : Math.min(0.5, (info.duration || 0) / 2);
      try {
        await run(ffmpegPath(), [
          '-y', '-v', 'error', ...(isImage ? [] : ['-ss', at.toFixed(2)]), '-i', dest,
          '-frames:v', '1', '-vf', 'scale=320:-2', path.join(this.thumbDir, thumb),
        ]);
      } catch {
        thumb = null;
      }
    }
    const item = {
      id,
      kind,
      media: kind === 'sound' ? 'audio' : isImage ? 'image' : 'video',
      file,
      originalName: path.basename(src),
      name,
      tags,
      width: info.width || 0,
      height: info.height || 0,
      duration: isImage ? 0 : info.duration || 0,
      hasAudio: Boolean(info.hasAudio),
      thumb,
      addedAt: new Date().toISOString(),
      ...(meta.source ? { source: meta.source } : {}),
    };
    this.items.unshift(item);
    return item;
  }

  async update(id, patch) {
    const it = this.items.find((i) => i.id === id);
    if (!it) throw new Error('Item not found');
    if (typeof patch.name === 'string') it.name = patch.name.trim() || it.name;
    if (patch.tags !== undefined) it.tags = normalizeTags(patch.tags);
    if (patch.kind === 'meme' || patch.kind === 'sound') {
      if (patch.kind === 'meme' && it.media === 'audio') throw new Error('A sound file cannot be a meme.');
      it.kind = patch.kind;
    }
    await this.save();
    return this.resolve(it);
  }

  async remove(id) {
    const it = this.items.find((i) => i.id === id);
    if (!it) return;
    this.items = this.items.filter((i) => i !== it);
    await this.save();
    await fs.rm(path.join(this.mediaDir, it.file), { force: true });
    if (it.thumb) await fs.rm(path.join(this.thumbDir, it.thumb), { force: true });
  }
}

async function probeAudio(file) {
  const { stdout } = await run(ffprobePath(), ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
  const info = JSON.parse(stdout);
  if (!(info.streams || []).some((s) => s.codec_type === 'audio')) throw new Error('No sound in this file');
  return { duration: Number(info.format && info.format.duration) || 0, hasAudio: true };
}
