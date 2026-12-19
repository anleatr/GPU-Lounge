const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopTasks', {
  opened: () => ipcRenderer.send('desktop:tasks-opened'),
});

contextBridge.exposeInMainWorld('desktopStorage', {
  changeDirectory: () => ipcRenderer.send('desktop:change-data-directory'),
});

contextBridge.exposeInMainWorld('desktopUpdates', {
  send: action => ipcRenderer.send('desktop:update', action),
  onState: listener => { ipcRenderer.on('desktop:update-state', (_event, state) => listener(state)); },
});
