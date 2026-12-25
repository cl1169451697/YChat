import { contextBridge, ipcRenderer } from 'electron'
import { createApi } from './api'

if (process.isMainFrame) {
  const api = createApi(ipcRenderer)
  contextBridge.exposeInMainWorld('yxin', api)
}
