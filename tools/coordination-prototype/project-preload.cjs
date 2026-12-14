const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dosaiProject', {
  view: () => ipcRenderer.invoke('coordination:view'),
  run: (...args) => ipcRenderer.invoke('coordination:run', ...args),
  resume: () => ipcRenderer.invoke('coordination:resume'),
  acknowledge: id => ipcRenderer.invoke('coordination:acknowledge', id),
  stop: () => ipcRenderer.invoke('coordination:stop'),
  subscribe: observer => {
    ipcRenderer.on('coordination:update', (_event, record) => observer(record));
  },
});
