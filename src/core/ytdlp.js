// Finds and downloads short meme clips and sounds from YouTube with yt-dlp
// (free, open source: https://github.com/yt-dlp/yt-dlp). The app downloads
// yt-dlp itself on first use, after the user agrees, and keeps it updated,
// because YouTube changes often and old versions stop working.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ffmpegPath, run } from './ffmpeg.js';

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

export function ytdlpFileName(platform = process.platform) {
  if (platform === 'win32') return 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  return 'yt-dlp_linux';
}

export async function ytdlpStatus(toolsDir) {
  const bin = process.env.NVE_YTDLP || path.join(toolsDir, ytdlpFileName());
  try {
    const st = await fs.stat(bin);
    return { installed: true, path: bin, updatedAt: st.mtime.toISOString(), ageDays: (Date.now() - st.mtimeMs) / 864e5 };
  } catch {
    return { installed: false, path: bin };
  }
}

// Downloads (or refreshes) the yt-dlp program into toolsDir.
export async function installYtdlp(toolsDir, onProgress) {
  await fs.mkdir(toolsDir, { recursive: true });
  const name = ytdlpFileName();
  const res = await fetch(RELEASE + name, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Could not download yt-dlp (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks = [];
  let got = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    got += chunk.length;
    if (onProgress && total) onProgress(got / total);
  }
  const tmp = path.join(toolsDir, `${name}.download`);
  const dest = path.join(toolsDir, name);
  await fs.writeFile(tmp, Buffer.concat(chunks.map((c) => Buffer.from(c))));
  if (process.platform !== 'win32') await fs.chmod(tmp, 0o755);
  await fs.rename(tmp, dest);
  return dest;
}

function runYtdlp(bin, args, { signal } = {}) {
  return new Promise((resolve, reject) => {
    // A .mjs "yt-dlp" is the test stand-in; run it with Node.
    const child = /\.m?js$/.test(bin)
      ? spawn(process.execPath, [bin, ...args], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
      : spawn(bin, args, { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    if (signal) signal.addEventListener('abort', () => child.kill(), { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      // 101 = stopped because --max-downloads was reached, which is what we want.
      if (code === 0 || code === 101) resolve({ out, err });
      else reject(new Error(err.split('\n').filter((l) => /ERROR/.test(l)).pop() || `yt-dlp failed (code ${code})`));
    });
  });
}

// Searches YouTube and downloads the first short result (<= maxSource seconds).
export async function downloadFirstMatch(bin, query, { kind, dir, maxSource = 90, signal } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const base = `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const format = kind === 'sound' ? 'ba[ext=m4a]/ba/b' : 'b[ext=mp4][height<=720]/b[height<=720]/b';
  const args = [
    `ytsearch8:${query}`,
    '--match-filter', `duration <= ${maxSource} & !is_live`,
    '--max-downloads', '1',
    '--no-playlist',
    '--no-progress',
    '--no-warnings',
    '-f', format,
    '--ffmpeg-location', path.dirname(ffmpegPath()),
    '--print', 'after_move:%(filepath)s\t%(title)s\t%(webpage_url)s\t%(duration)s',
    '-o', path.join(dir, `${base}.%(ext)s`),
  ];
  const { out } = await runYtdlp(bin, args, { signal });
  const line = out.trim().split('\n').filter(Boolean).pop();
  if (!line) throw new Error('No short video found for this search.');
  const [file, title, url, duration] = line.split('\t');
  await fs.access(file);
  return { file, title, url, duration: Number(duration) || 0 };
}

// Cuts a downloaded file down to the useful part:
// sounds start at the first loud moment, memes keep the first seconds.
export async function trimMedia(src, dest, { kind, seconds }) {
  const len = Math.min(Math.max(Number(seconds) || 3, 0.5), 10).toFixed(2);
  const args = ['-y', '-v', 'error', '-i', src];
  if (kind === 'sound') {
    args.push(
      '-vn',
      '-af', `silenceremove=start_periods=1:start_threshold=-40dB:start_silence=0.05,atrim=0:${len},afade=t=out:st=${Math.max(0, len - 0.15).toFixed(2)}:d=0.15`,
      '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-q:a', '3',
      dest,
    );
  } else {
    args.push(
      '-t', len,
      '-vf', "scale='min(720,iw)':-2,fps=30",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k',
      '-movflags', '+faststart',
      dest,
    );
  }
  await run(ffmpegPath(), args);
  return dest;
}
