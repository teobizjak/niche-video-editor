import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe } from '../core/ffmpeg.js';
import { renderProject } from '../core/render.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let win;
let exportAbort = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#15161a',
    title: 'Niche Video Editor',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(here, '../renderer/index.html'));
  if (process.env.NVE_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  if (process.env.NVE_SMOKE_PROJECT) runSmokeTest();
}

// Used by `npm run smoke`: loads a project, seeks, screenshots the window.
function runSmokeTest() {
  const wc = win.webContents;
  wc.on('console-message', (_e, ...args) => console.log('[renderer]', args.join(' ')));
  wc.once('did-finish-load', async () => {
    try {
      const project = JSON.parse(await fs.readFile(process.env.NVE_SMOKE_PROJECT, 'utf8'));
      const seek = Number(process.env.NVE_SMOKE_SEEK || 1);
      await new Promise((r) => setTimeout(r, 1500));
      await wc.executeJavaScript(`(async () => {
        await window.__nve.setProject(${JSON.stringify(project)}, null);
        const v = document.querySelector('#video');
        v.currentTime = ${seek};
        await new Promise((r) => v.addEventListener('seeked', r, { once: true }));
        window.__nve.draw();
        return v.readyState;
      })()`);
      await new Promise((r) => setTimeout(r, 500));
      const img = await wc.capturePage();
      await fs.writeFile(process.env.NVE_SMOKE_OUT || 'smoke.png', img.toPNG());
      console.log('SMOKE_OK');
    } catch (err) {
      console.error('SMOKE_FAIL', err);
      process.exitCode = 1;
    }
    app.quit();
  });
}

const VIDEO_FILTERS = [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] }];
const PROJECT_FILTERS = [{ name: 'Niche Video project', extensions: ['nve.json', 'json'] }];

ipcMain.handle('clip:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: VIDEO_FILTERS });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  return { path: file, ...(await probe(file)) };
});

ipcMain.handle('clip:probe', async (_e, file) => ({ path: file, ...(await probe(file)) }));

ipcMain.handle('project:save', async (_e, project, currentPath) => {
  let file = currentPath;
  if (!file) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: 'my-short.nve.json',
      filters: PROJECT_FILTERS,
    });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  await fs.writeFile(file, JSON.stringify(project, null, 2), 'utf8');
  return file;
});

ipcMain.handle('project:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: PROJECT_FILTERS });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  return { path: file, project: JSON.parse(await fs.readFile(file, 'utf8')) };
});

ipcMain.handle('srt:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Subtitles', extensions: ['srt'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return fs.readFile(r.filePaths[0], 'utf8');
});

ipcMain.handle('export:start', async (_e, project) => {
  const base = project.clip.path
    ? path.basename(project.clip.path).replace(/\.[^.]+$/, '')
    : 'short';
  const r = await dialog.showSaveDialog(win, {
    defaultPath: `${base}-short.mp4`,
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  if (r.canceled || !r.filePath) return { cancelled: true };
  exportAbort = new AbortController();
  try {
    await renderProject(project, r.filePath, {
      signal: exportAbort.signal,
      onProgress: (p) => win.webContents.send('export:progress', p),
    });
    return { file: r.filePath };
  } catch (err) {
    return err.cancelled ? { cancelled: true } : { error: err.message };
  } finally {
    exportAbort = null;
  }
});

ipcMain.handle('export:cancel', () => {
  if (exportAbort) exportAbort.abort();
});

ipcMain.handle('shell:show', (_e, file) => shell.showItemInFolder(file));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
