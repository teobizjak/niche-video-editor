const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openClip: () => ipcRenderer.invoke('clip:open'),
  probeClip: (file) => ipcRenderer.invoke('clip:probe', file),
  pathForFile: (file) => webUtils.getPathForFile(file),
  saveProject: (project, currentPath) => ipcRenderer.invoke('project:save', project, currentPath),
  openProject: () => ipcRenderer.invoke('project:open'),
  openSrt: () => ipcRenderer.invoke('srt:open'),
  exportVideo: (project) => ipcRenderer.invoke('export:start', project),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  showInFolder: (file) => ipcRenderer.invoke('shell:show', file),
  openConsole: () => ipcRenderer.invoke('shell:console'),
  library: {
    get: () => ipcRenderer.invoke('library:get'),
    import: (files, kind) => ipcRenderer.invoke('library:import', files, kind),
    update: (id, patch) => ipcRenderer.invoke('library:update', id, patch),
    remove: (id) => ipcRenderer.invoke('library:remove', id),
    chooseDir: () => ipcRenderer.invoke('library:choose-dir'),
    openFolder: () => ipcRenderer.invoke('library:open-folder'),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    testKey: () => ipcRenderer.invoke('settings:test-key'),
  },
  ai: {
    transcribe: (project) => ipcRenderer.invoke('ai:transcribe', project),
    autoEdit: (project, notes) => ipcRenderer.invoke('ai:autoedit', project, notes),
    onProgress: (cb) => {
      const handler = (_e, p) => cb(p);
      ipcRenderer.on('ai:progress', handler);
      return () => ipcRenderer.removeListener('ai:progress', handler);
    },
  },
  trending: {
    status: () => ipcRenderer.invoke('trending:status'),
    find: (opts) => ipcRenderer.invoke('trending:find', opts),
    import: (items) => ipcRenderer.invoke('trending:import', items),
    cancel: () => ipcRenderer.invoke('trending:cancel'),
    onProgress: (cb) => {
      const handler = (_e, p) => cb(p);
      ipcRenderer.on('trending:progress', handler);
      return () => ipcRenderer.removeListener('trending:progress', handler);
    },
  },
  presets: {
    load: () => ipcRenderer.invoke('presets:load'),
    save: (data) => ipcRenderer.invoke('presets:save', data),
    exportFile: (name, data) => ipcRenderer.invoke('presets:export', { name, data }),
    importFile: () => ipcRenderer.invoke('presets:import'),
  },
  autosave: {
    save: (project) => ipcRenderer.invoke('autosave:save', project),
    load: () => ipcRenderer.invoke('autosave:load'),
  },
  onExportProgress: (cb) => {
    const handler = (_e, p) => cb(p);
    ipcRenderer.on('export:progress', handler);
    return () => ipcRenderer.removeListener('export:progress', handler);
  },
});
