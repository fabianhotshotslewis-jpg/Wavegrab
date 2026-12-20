const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('WG', {
  settings: () => ipcRenderer.invoke('settings'), saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  pickFolder: () => ipcRenderer.invoke('pick-folder'), openFolder: (f) => ipcRenderer.invoke('open-folder', f), showFile: (f) => ipcRenderer.invoke('show-file', f),
  engine: () => ipcRenderer.invoke('engine'), updateEngine: () => ipcRenderer.invoke('update-engine'),
  info: (u) => ipcRenderer.invoke('info', u), download: (j) => ipcRenderer.invoke('download', j), cancel: (id) => ipcRenderer.invoke('cancel', id),
  pickFiles: () => ipcRenderer.invoke('pick-files'), convert: (j) => ipcRenderer.invoke('convert', j), pathOf: (f) => { try { return webUtils.getPathForFile(f) || ''; } catch (e) { return ''; } },
  sortPick: () => ipcRenderer.invoke('sort-pick'), sortScan: (p) => ipcRenderer.invoke('sort-scan', p), sortCancel: () => ipcRenderer.invoke('sort-cancel'),
  sortRemove: (f) => ipcRenderer.invoke('sort-remove', f), sortArrange: (songs, base) => ipcRenderer.invoke('sort-arrange', { songs, base }),
  updateInfo: () => ipcRenderer.invoke('update-info'), updateCheck: () => ipcRenderer.invoke('update-check'), updateRestart: () => ipcRenderer.invoke('update-restart'),
  artClean: (f) => ipcRenderer.invoke('art-clean', f),
  on: (ch, cb) => ipcRenderer.on(ch, (e, d) => cb(d)),
});
