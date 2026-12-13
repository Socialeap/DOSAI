const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sheet', Object.freeze({
  start: () => ipcRenderer.invoke('sheet:start'),
  resume: () => ipcRenderer.invoke('sheet:resume'),
  stop: () => ipcRenderer.invoke('sheet:stop'),
  view: () => ipcRenderer.invoke('sheet:view'),
  onUpdate: callback => {
    ipcRenderer.on('sheet:update', (_event, view) => callback(view));
  },
}));
