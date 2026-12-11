#!/usr/bin/env node
// Render a project file without the app:  npm run render -- project.json out.mp4
import fs from 'node:fs/promises';
import path from 'node:path';
import { renderProject } from '../core/render.js';

const [projectFile, outFile] = process.argv.slice(2);
if (!projectFile || !outFile) {
  console.error('Usage: npm run render -- <project.json> <out.mp4>');
  process.exit(1);
}
const project = JSON.parse(await fs.readFile(projectFile, 'utf8'));
if (project.clip && project.clip.path && !path.isAbsolute(project.clip.path)) {
  project.clip.path = path.resolve(path.dirname(projectFile), project.clip.path);
}
let lastPct = -1;
await renderProject(project, outFile, {
  onProgress: (p) => {
    const pct = Math.floor(p * 100);
    if (pct >= lastPct + 10 || pct === 100) {
      lastPct = pct;
      console.log(`${pct}%`);
    }
  },
});
console.log(`Done: ${outFile}`);
