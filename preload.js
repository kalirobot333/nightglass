const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('glass', {
  config: ipcRenderer.sendSync('config:get'),
  wall: () => ipcRenderer.invoke('wall:get'),
  onWall: cb => ipcRenderer.on('wall:set', (_e, url) => cb(url)),
  onPos: cb => ipcRenderer.on('win:pos', (_e, b) => cb(b)),
  ptyStart: s => ipcRenderer.send('pty:start', s),
  ptyWrite: d => ipcRenderer.send('pty:write', d),
  ptyResize: s => ipcRenderer.send('pty:resize', s),
  onPty: cb => ipcRenderer.on('pty:data', (_e, d) => cb(d)),
  fsHome: () => ipcRenderer.invoke('fs:home'),
  fsList: dir => ipcRenderer.invoke('fs:list', dir),
  fsRead: file => ipcRenderer.invoke('fs:read', file),
  fsReveal: p => ipcRenderer.send('fs:reveal', p),
  gitStatus: dir => ipcRenderer.invoke('git:status', dir),
  gitDiff: (root, file, code) => ipcRenderer.invoke('git:diff', root, file, code),
  onKey: cb => ipcRenderer.on('key', (_e, m) => cb(m)),
  phone: rect => ipcRenderer.send('phone:place', rect),
  ctl: a => ipcRenderer.send('win:ctl', a),
  external: u => ipcRenderer.send('open:external', u)
});
