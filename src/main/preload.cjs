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
  library: {
    get: () => ipcRenderer.invoke('library:get'),
    import: (files, kind) => ipcRenderer.invoke('library:import', files, kind),
    update: (id, patch) => ipcRenderer.invoke('library:update', id, patch),
    remove: (id) => ipcRenderer.invoke('library:remove', id),
    chooseDir: () => ipcRenderer.invoke('library:choose-dir'),
    openFolder: () => ipcRenderer.invoke('library:open-folder'),
  },
  onExportProgress: (cb) => {
    const handler = (_e, p) => cb(p);
    ipcRenderer.on('export:progress', handler);
    return () => ipcRenderer.removeListener('export:progress', handler);
  },
});
