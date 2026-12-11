import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe } from '../core/ffmpeg.js';
import { renderProject } from '../core/render.js';
import { Library, VIDEO_EXT, IMAGE_EXT, AUDIO_EXT } from '../core/library.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let win;
let exportAbort = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 900,
    minWidth: 1280,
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
        const sel = ${JSON.stringify(process.env.NVE_SMOKE_SCROLL || '')};
        if (sel) document.querySelector(sel).scrollIntoView();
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

// ---------- settings + library ----------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {};
let library = null;

async function loadSettings() {
  try {
    settings = JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
  } catch {
    settings = {};
  }
  if (!settings.libraryDir) {
    settings.libraryDir = path.join(app.getPath('documents'), 'Niche Video Editor', 'Library');
  }
}

async function saveSettings() {
  await fs.mkdir(path.dirname(settingsFile()), { recursive: true });
  await fs.writeFile(settingsFile(), JSON.stringify(settings, null, 2), 'utf8');
}

async function getLibrary() {
  if (!library || library.dir !== settings.libraryDir) {
    library = await new Library(process.env.NVE_LIBRARY_DIR || settings.libraryDir).load();
  }
  return library;
}

function libraryState(lib) {
  return { dir: lib.dir, items: lib.list(), tags: lib.allTags() };
}

ipcMain.handle('library:get', async () => libraryState(await getLibrary()));

ipcMain.handle('library:import', async (_e, files, kind) => {
  const lib = await getLibrary();
  let list = files;
  if (!list) {
    const r = await dialog.showOpenDialog(win, {
      title: kind === 'sound' ? 'Add sounds' : 'Add memes',
      properties: ['openFile', 'multiSelections'],
      filters:
        kind === 'sound'
          ? [{ name: 'Sounds', extensions: [...AUDIO_EXT, ...VIDEO_EXT] }]
          : [{ name: 'Memes (video, gif, image)', extensions: [...VIDEO_EXT, ...IMAGE_EXT] }],
    });
    if (r.canceled) return { ...libraryState(lib), added: [], skipped: [] };
    list = r.filePaths;
  }
  const res = await lib.importFiles(list, { kind });
  return { ...libraryState(lib), ...res };
});

ipcMain.handle('library:update', async (_e, id, patch) => {
  const lib = await getLibrary();
  await lib.update(id, patch);
  return libraryState(lib);
});

ipcMain.handle('library:remove', async (_e, id) => {
  const lib = await getLibrary();
  await lib.remove(id);
  return libraryState(lib);
});

ipcMain.handle('library:choose-dir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose library folder',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: settings.libraryDir,
  });
  if (r.canceled || !r.filePaths[0]) return libraryState(await getLibrary());
  settings.libraryDir = r.filePaths[0];
  await saveSettings();
  return libraryState(await getLibrary());
});

ipcMain.handle('library:open-folder', async () => shell.openPath((await getLibrary()).dir));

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

app.whenReady().then(async () => {
  await loadSettings();
  createWindow();
});
app.on('window-all-closed', () => app.quit());
