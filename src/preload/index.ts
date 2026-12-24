import { contextBridge, ipcRenderer } from 'electron'
import type { CrawlRequest, ProgressEvent, Vrt2SitesApi, VrtRequest } from '../shared/types'

const api: Vrt2SitesApi = {
  checkBrowser: () => ipcRenderer.invoke('vrt:check-browser'),
  selectOutputDirectory: () => ipcRenderer.invoke('vrt:select-output-dir'),
  crawlSites: (request: CrawlRequest) => ipcRenderer.invoke('vrt:crawl', request),
  cancelCrawl: () => ipcRenderer.invoke('vrt:cancel-crawl'),
  runVrt: (request: VrtRequest) => ipcRenderer.invoke('vrt:run', request),
  cancelVrt: () => ipcRenderer.invoke('vrt:cancel-run'),
  readOutputImage: (outputDir: string, relativePath: string) =>
    ipcRenderer.invoke('vrt:read-output-image', outputDir, relativePath),
  openExternalPath: (targetPath: string) =>
    ipcRenderer.invoke('vrt:open-external-path', targetPath),
  onProgress: (callback: (event: ProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ProgressEvent): void => {
      callback(payload)
    }
    ipcRenderer.on('vrt:progress', listener)
    return () => {
      ipcRenderer.removeListener('vrt:progress', listener)
    }
  }
}

contextBridge.exposeInMainWorld('vrt2sites', api)
