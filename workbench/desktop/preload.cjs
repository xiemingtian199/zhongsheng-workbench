const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zhongshengDesktop', {
  isDesktopApp: true,
  retryConnect: () => ipcRenderer.invoke('zhongsheng:retry-connect'),
  getServerState: () => ipcRenderer.invoke('zhongsheng:get-server-state'),
  saveServerConfig: (payload) => ipcRenderer.invoke('zhongsheng:save-server-config', payload),
  testServerUrl: (url) => ipcRenderer.invoke('zhongsheng:test-server-url', url),
  openServerSettings: () => ipcRenderer.invoke('zhongsheng:open-server-settings'),
  closeSettingsWindow: () => ipcRenderer.invoke('zhongsheng:close-settings-window'),
});
