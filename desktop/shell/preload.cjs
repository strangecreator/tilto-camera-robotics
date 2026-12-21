const { contextBridge, ipcRenderer } = require('electron')

const version = process.argv.find(item => item.startsWith('--tilto-build='))?.split('=')[1]

contextBridge.exposeInMainWorld('tiltoDesktop', {
  version,
  platform: process.platform,
  checkUpdate: url => ipcRenderer.invoke('updates:check', url),
  installUpdate: () => ipcRenderer.invoke('updates:install')
})
