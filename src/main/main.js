import { app, BrowserWindow, dialog, ipcMain, shell, safeStorage, utilityProcess } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe } from '../core/ffmpeg.js';
import { renderProject } from '../core/render.js';
import { Library, VIDEO_EXT, IMAGE_EXT, AUDIO_EXT } from '../core/library.js';
import { planEdit, applyPlan, explainApiError, DEFAULT_MODEL, MODELS } from '../core/autoedit.js';
import { normalizeProject, trimRange } from '../core/project.js';
import Anthropic from '@anthropic-ai/sdk';
import { findTrending, importSuggestion } from '../core/trending.js';
import { ytdlpStatus, installYtdlp } from '../core/ytdlp.js';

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
      if (process.env.NVE_SMOKE_JS) {
        console.log('smoke js ->', await wc.executeJavaScript(process.env.NVE_SMOKE_JS));
      }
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

// ---------- AI: API key, transcription, auto edit ----------

function getApiKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  if (!settings.apiKeyEnc) return '';
  try {
    const buf = Buffer.from(settings.apiKeyEnc, 'base64');
    return settings.apiKeyPlain ? buf.toString('utf8') : safeStorage.decryptString(buf);
  } catch {
    return '';
  }
}

function settingsView() {
  const key = getApiKey();
  return {
    hasKey: Boolean(key),
    keyHint: key ? `${key.slice(0, 7)}…${key.slice(-4)}` : '',
    fromEnv: Boolean(process.env.ANTHROPIC_API_KEY),
    model: settings.model || DEFAULT_MODEL,
    models: MODELS,
    libraryDir: settings.libraryDir,
  };
}

ipcMain.handle('settings:get', () => settingsView());

ipcMain.handle('settings:set', async (_e, patch) => {
  if (typeof patch.apiKey === 'string') {
    const key = patch.apiKey.trim();
    if (!key) {
      delete settings.apiKeyEnc;
      delete settings.apiKeyPlain;
    } else if (safeStorage.isEncryptionAvailable()) {
      settings.apiKeyEnc = safeStorage.encryptString(key).toString('base64');
      delete settings.apiKeyPlain;
    } else {
      settings.apiKeyEnc = Buffer.from(key, 'utf8').toString('base64');
      settings.apiKeyPlain = true;
    }
  }
  if (typeof patch.model === 'string' && MODELS.some((m) => m.id === patch.model)) settings.model = patch.model;
  await saveSettings();
  return settingsView();
});

ipcMain.handle('settings:test-key', async () => {
  const key = getApiKey();
  if (!key) return { ok: false, message: 'No API key saved.' };
  try {
    const client = new Anthropic({ apiKey: key, maxRetries: 1 });
    await client.models.retrieve(settings.model || DEFAULT_MODEL);
    return { ok: true, message: 'The key works.' };
  } catch (err) {
    return { ok: false, message: explainApiError(err) };
  }
});

function modelsDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'models') : path.resolve(here, '../../models');
}

function sendAi(stage, extra = {}) {
  if (win && !win.isDestroyed()) win.webContents.send('ai:progress', { stage, ...extra });
}

const STAGE_TEXT = {
  audio: 'Reading the audio…',
  model: 'Loading speech recognition…',
  download: 'Downloading speech recognition (first time only)…',
  transcribe: 'Listening to the clip…',
};

function runTranscription(file, start, end) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(here, 'transcribe-process.js'), [], { serviceName: 'Speech recognition' });
    let settled = false;
    child.on('message', (msg) => {
      if (msg.type === 'progress') sendAi('transcribe', { text: STAGE_TEXT[msg.stage] || 'Listening…', progress: msg.progress });
      else if (msg.type === 'done') {
        settled = true;
        resolve(msg.result);
        child.kill();
      } else if (msg.type === 'error') {
        settled = true;
        reject(new Error(msg.message));
        child.kill();
      }
    });
    child.on('exit', (code) => {
      if (!settled) reject(new Error(`Speech recognition stopped unexpectedly (code ${code}).`));
    });
    child.postMessage({
      file,
      start,
      end,
      modelsDir: modelsDir(),
      cacheDir: path.join(app.getPath('userData'), 'models'),
    });
  });
}

async function transcriptFor(project, force) {
  const { start, end } = trimRange(project);
  const t = project.transcript;
  if (!force && t && t.clipPath === project.clip.path && t.start <= start + 0.01 && t.end >= end - 0.01) return t;
  const result = await runTranscription(project.clip.path, start, end);
  return { clipPath: project.clip.path, start, end, words: result.words, text: result.text };
}

ipcMain.handle('ai:transcribe', async (_e, raw) => {
  try {
    const project = normalizeProject(raw);
    const transcript = await transcriptFor(project, true);
    return { transcript };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('ai:autoedit', async (_e, raw, notes) => {
  try {
    const project = normalizeProject(raw);
    if (!project.clip.path) return { error: 'Open a clip first.' };
    const apiKey = getApiKey();
    if (!apiKey) return { error: 'Add the Claude API key in Settings first.', needsKey: true };
    Object.assign(project.clip, await probe(project.clip.path));
    sendAi('transcribe', { text: 'Listening to the clip…' });
    project.transcript = await transcriptFor(project, false);
    const lib = await getLibrary();
    const items = lib.list();
    const { plan, model } = await planEdit({
      project,
      words: project.transcript.words,
      library: items,
      notes,
      apiKey,
      model: settings.model || DEFAULT_MODEL,
      onStatus: (text) => sendAi('plan', { text }),
      baseURL: process.env.NVE_ANTHROPIC_BASE_URL, // tests only
    });
    const { project: edited, skipped } = applyPlan(project, plan, project.transcript.words, items);
    edited.transcript = project.transcript;
    edited.ai = { notes: notes || '', summary: plan.summary || '' };
    return { project: edited, plan, model, skipped, libraryEmpty: items.length === 0 };
  } catch (err) {
    return { error: explainApiError(err) };
  }
});

// ---------- Get trending ----------

const toolsDir = () => path.join(app.getPath('userData'), 'tools');
let trendingAbort = null;

ipcMain.handle('trending:status', async () => ({
  ytdlp: await ytdlpStatus(toolsDir()),
  consent: Boolean(settings.ytdlpConsent),
  hasKey: Boolean(getApiKey()),
}));

ipcMain.handle('trending:find', async (_e, opts) => {
  try {
    const lib = await getLibrary();
    const items = await findTrending({
      apiKey: getApiKey(),
      model: settings.model || DEFAULT_MODEL,
      memes: opts.memes,
      sounds: opts.sounds,
      focus: opts.focus,
      existing: lib.items.map((i) => i.name),
      onStatus: (text) => win.webContents.send('trending:progress', { text }),
      baseURL: process.env.NVE_ANTHROPIC_BASE_URL,
    });
    return { items };
  } catch (err) {
    return { error: explainApiError(err) };
  }
});

ipcMain.handle('trending:import', async (_e, items) => {
  const send = (p) => win.webContents.send('trending:progress', p);
  try {
    settings.ytdlpConsent = true;
    await saveSettings();
    let st = await ytdlpStatus(toolsDir());
    if (!st.installed || st.ageDays > 7) {
      send({ text: st.installed ? 'Updating the download helper…' : 'Downloading the download helper (yt-dlp)…' });
      try {
        await installYtdlp(toolsDir(), (p) => send({ text: `Downloading the download helper… ${Math.round(p * 100)}%` }));
      } catch (err) {
        if (!st.installed) throw err; // an old copy still works most of the time
      }
      st = await ytdlpStatus(toolsDir());
    }
    const lib = await getLibrary();
    const workDir = path.join(app.getPath('temp'), 'nve-trending');
    trendingAbort = new AbortController();
    let added = 0;
    for (const item of items) {
      if (trendingAbort.signal.aborted) break;
      send({ id: item.id, state: 'working', text: `Getting "${item.name}"…` });
      try {
        await importSuggestion(item, { ytdlp: st.path, library: lib, workDir, signal: trendingAbort.signal });
        added += 1;
        send({ id: item.id, state: 'done' });
      } catch (err) {
        send({ id: item.id, state: 'failed', error: err.message.slice(0, 200) });
      }
    }
    return { ...libraryState(lib), added };
  } catch (err) {
    return { error: err.message };
  } finally {
    trendingAbort = null;
  }
});

ipcMain.handle('trending:cancel', () => trendingAbort && trendingAbort.abort());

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

// ---------- autosave ----------
const autosaveFile = () => path.join(app.getPath('userData'), 'autosave.nve.json');

ipcMain.handle('autosave:save', async (_e, project) => {
  const file = autosaveFile();
  await fs.writeFile(`${file}.tmp`, JSON.stringify({ savedAt: new Date().toISOString(), project }), 'utf8');
  await fs.rename(`${file}.tmp`, file);
});

ipcMain.handle('autosave:load', async () => {
  try {
    return JSON.parse(await fs.readFile(autosaveFile(), 'utf8'));
  } catch {
    return null;
  }
});

// ---------- style presets ----------
const presetsFile = () => path.join(app.getPath('userData'), 'presets.json');
const STYLE_FILTERS = [{ name: 'Style presets', extensions: ['nvestyle', 'json'] }];

ipcMain.handle('presets:load', async () => {
  try {
    return JSON.parse(await fs.readFile(presetsFile(), 'utf8'));
  } catch {
    return { presets: [], defaultId: null };
  }
});

ipcMain.handle('presets:save', async (_e, data) => {
  const file = presetsFile();
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(`${file}.tmp`, file);
});

ipcMain.handle('presets:export', async (_e, { name, data }) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: `${String(name || 'styles').replace(/[\\/:*?"<>|]/g, '_')}.nvestyle`,
    filters: STYLE_FILTERS,
  });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, JSON.stringify(data, null, 2), 'utf8');
  return r.filePath;
});

ipcMain.handle('presets:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: STYLE_FILTERS });
  if (r.canceled || !r.filePaths[0]) return null;
  return JSON.parse(await fs.readFile(r.filePaths[0], 'utf8'));
});

ipcMain.handle('shell:show', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('shell:console', () => shell.openExternal('https://console.anthropic.com/settings/keys'));

app.whenReady().then(async () => {
  await loadSettings();
  createWindow();
});
app.on('window-all-closed', () => app.quit());
