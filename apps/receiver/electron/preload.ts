/**
 * Preload for the presentation window only. Exposes a minimal bridge so the
 * display page can ask the shell to show live websites in a native browser
 * view (no framing restrictions, full remote navigation).
 */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("resonanceShell", {
  web: {
    open: (url: string) => ipcRenderer.invoke("web:open", url),
    command: (action: string, value?: number) => ipcRenderer.invoke("web:command", action, value),
    setVisible: (visible: boolean) => ipcRenderer.invoke("web:visible", visible),
    close: () => ipcRenderer.invoke("web:close"),
  },
});
