const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("widgetWindow", {
  minimize: () => ipcRenderer.invoke("window:minimize"),
  close: () => ipcRenderer.invoke("window:close"),
  toggleAlwaysOnTop: () => ipcRenderer.invoke("window:toggleAlwaysOnTop")
});

contextBridge.exposeInMainWorld("clipboardText", {
  read: () => ipcRenderer.invoke("clipboard:readText")
});

contextBridge.exposeInMainWorld("audioCapture", {
  listDevices: () => ipcRenderer.invoke("audio:listDevices"),
  startLoopback: (deviceName) => ipcRenderer.invoke("audio:startLoopback", { deviceName }),
  stopLoopback: () => ipcRenderer.invoke("audio:stopLoopback"),
  transcribeChunk: (payload) => ipcRenderer.invoke("audio:transcribeChunk", payload),
  onTranscript: (callback) => {
    const listener = (_event, text) => callback(text);
    ipcRenderer.on("audio:transcript", listener);
    return () => ipcRenderer.removeListener("audio:transcript", listener);
  },
  onStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("audio:status", listener);
    return () => ipcRenderer.removeListener("audio:status", listener);
  }
});
