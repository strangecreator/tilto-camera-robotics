const { contextBridge, ipcRenderer } = require('electron')

const call = (name) => (data) => ipcRenderer.invoke('board:' + name, data)
contextBridge.exposeInMainWorld('tiltoBoard', {
  settings: call('settings'),
  save: call('save'),
  check: call('check'),
  install: call('install'),
  scan: call('scan'),
  logs: call('logs'),
  copy: call('copy'),
  inspect: call('inspect'),
  connect: call('connect'),
  disconnect: call('disconnect'),
  listen: (callback) => {
    ipcRenderer.on('board:state', (_, state) => callback(state))
  }
})
