const { contextBridge, ipcRenderer } = require('electron');

const unwrap = async (p) => {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

contextBridge.exposeInMainWorld('api', {
  probe: (file) => unwrap(ipcRenderer.invoke('probe', file)),
  influxInfo: (cfg) => unwrap(ipcRenderer.invoke('influx:info', cfg)),
  passwordSet: (url, user, pw) => unwrap(ipcRenderer.invoke('password:set', url, user, pw)),
  passwordHas: (url, user) => unwrap(ipcRenderer.invoke('password:has', url, user)),
  influxDays: (cfg, m) => unwrap(ipcRenderer.invoke('influx:days', cfg, m)),
  influxSeries: (cfg, req) => unwrap(ipcRenderer.invoke('influx:series', cfg, req)),
  clearCache: () => unwrap(ipcRenderer.invoke('cache:clear')),
  makeProxy: (file) => unwrap(ipcRenderer.invoke('proxy:make', file)),
  onProxyProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('proxy:progress', h);
    return () => ipcRenderer.removeListener('proxy:progress', h);
  },
  cameraMotion: (file) => unwrap(ipcRenderer.invoke('camera:motion', file)),
  onMotionProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('motion:progress', h);
    return () => ipcRenderer.removeListener('motion:progress', h);
  },
  openVideos: () => ipcRenderer.invoke('dialog:openVideos'),
  openDataFiles: () => ipcRenderer.invoke('dialog:openDataFiles'),
  saveFileDialog: (opts) => ipcRenderer.invoke('dialog:saveFile', opts),
  saveProject: (file, json) => unwrap(ipcRenderer.invoke('project:save', file, json)),
  saveText: (file, text) => unwrap(ipcRenderer.invoke('text:save', file, text)),
  openProject: () => unwrap(ipcRenderer.invoke('project:open')),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  fileExists: (p) => ipcRenderer.invoke('file:exists', p),
  exportEncoders: () => unwrap(ipcRenderer.invoke('export:encoders')),
  exportStart: (opts) => ipcRenderer.invoke('export:start', opts),
  exportFrame: (id, buf) => ipcRenderer.invoke('export:frame', id, buf),
  exportFinish: (id) => ipcRenderer.invoke('export:finish', id),
  exportCancel: (id) => ipcRenderer.invoke('export:cancel', id),
});
