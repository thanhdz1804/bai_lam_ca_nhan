import { contextBridge, ipcRenderer } from "electron";

export interface SaveFileResult {
  canceled: boolean;
  filePath?: string;
}

contextBridge.exposeInMainWorld("desktopAPI", {
  isElectron: true,
  getEngineUrl: (): Promise<string> => ipcRenderer.invoke("desktop:get-engine-url"),
  saveFile: (
    defaultName: string,
    bytes: Uint8Array,
    filters: { name: string; extensions: string[] }[]
  ): Promise<SaveFileResult> =>
    ipcRenderer.invoke("desktop:save-file", { defaultName, bytes, filters }),
  openPath: (filePath: string): Promise<void> => ipcRenderer.invoke("desktop:open-path", filePath),
  revealFile: (filePath: string): Promise<void> => ipcRenderer.invoke("desktop:reveal-file", filePath),
});
