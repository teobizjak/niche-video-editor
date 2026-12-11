// Finds the bundled ffmpeg/ffprobe binaries and wraps the calls we need.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Inside a packaged app the binaries live in app.asar.unpacked.
function unpacked(p) {
  return p ? p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1') : p;
}

export function ffmpegPath() {
  return process.env.NVE_FFMPEG || unpacked(require('ffmpeg-static'));
}

export function ffprobePath() {
  return process.env.NVE_FFPROBE || unpacked(require('ffprobe-static').path);
}

export function run(bin, args, { onStdout, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (d) => {
      const s = d.toString();
      stdout += s;
      if (onStdout) onStdout(s);
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    if (signal) {
      signal.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else {
        const err = new Error(
          signal && signal.aborted
            ? 'Export cancelled'
            : `${bin.split(/[\\/]/).pop()} failed (code ${code}):\n${stderr.slice(-3000)}`,
        );
        err.cancelled = Boolean(signal && signal.aborted);
        reject(err);
      }
    });
  });
}

// Width, height, duration and whether the file has sound.
export async function probe(file) {
  const { stdout } = await run(ffprobePath(), [
    '-v', 'error',
    '-show_streams',
    '-show_format',
    '-of', 'json',
    file,
  ]);
  const info = JSON.parse(stdout);
  const video = (info.streams || []).find((s) => s.codec_type === 'video');
  if (!video) throw new Error('This file has no video track.');
  let { width, height } = video;
  const sideRotation = ((video.side_data_list || []).find((d) => 'rotation' in d) || {}).rotation;
  const rotation = Math.abs(Number(sideRotation ?? (video.tags && video.tags.rotate) ?? 0)) % 360;
  if (rotation === 90 || rotation === 270) [width, height] = [height, width];
  return {
    width,
    height,
    duration: Number(info.format && info.format.duration) || 0,
    hasAudio: (info.streams || []).some((s) => s.codec_type === 'audio'),
  };
}
