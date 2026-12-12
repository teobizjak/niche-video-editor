#!/usr/bin/env node
// Stand-in for yt-dlp in tests: "downloads" a generated clip.
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const out = args[args.indexOf('-o') + 1];
const query = args[0];
const isSound = args[args.indexOf('-f') + 1].startsWith('ba');
if (/nothing/.test(query)) process.exit(101);
const file = out.replace('%(ext)s', isSound ? 'm4a' : 'mp4');
const ff = process.env.NVE_TEST_FFMPEG;
const r = isSound
  ? spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=1', '-f', 'lavfi', '-i', 'sine=f=300:d=3', '-filter_complex', '[0][1]concat=n=2:v=0:a=1', '-c:a', 'aac', file])
  : spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=1280x720:r=30:d=8', '-f', 'lavfi', '-i', 'sine=f=500:d=8', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
if (r.status !== 0) process.exit(2);
console.log(`${file}\t${query} title\thttps://youtube.example/watch?v=x\t${isSound ? 4 : 8}`);
