// Preload for the onboarding window only. The server's own pages get no preload and no access to Electron.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("hakushi", {
  initial: (): Promise<{ server: string; notice: string | null; canCancel: boolean; keychain: boolean }> => ipcRenderer.invoke("onboarding:initial"),
  connect: (server: string, key: string): Promise<{ ok: true } | { ok: false; error: string; field?: "server" | "key" }> =>
    ipcRenderer.invoke("onboarding:connect", server, key),
  cancel: (): Promise<void> => ipcRenderer.invoke("onboarding:cancel"),
});
