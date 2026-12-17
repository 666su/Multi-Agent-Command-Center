const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mccDesktop', {
  isDesktop: true,
  getPairing: () => ipcRenderer.invoke('mcc:get-pairing'),
  getMode: () => ipcRenderer.invoke('mcc:get-mode'),
  setLan: (enabled) => ipcRenderer.invoke('mcc:set-lan', !!enabled),
  connectRemote: (url, token) => ipcRenderer.invoke('mcc:connect-remote', { url, token }),
  connectLocal: () => ipcRenderer.invoke('mcc:connect-local'),
});
