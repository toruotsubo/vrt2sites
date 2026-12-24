import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron'
import { existsSync } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { t } from '../locales'
import type { CrawlRequest, ProgressEvent, VrtRequest } from '../shared/types'
import { checkAvailableBrowser } from './browser'
import { crawlTwoSites } from './crawler'
import { runVrtComparison } from './vrtRunner'

const APP_USER_MODEL_ID = 'com.vrt2sites.app'

let mainWindow: BrowserWindow | null = null
let activeCrawlController: AbortController | null = null
let activeVrtController: AbortController | null = null
let authorizedOutputDir: string | null = null
let authorizedReportPath: string | null = null
const activeNotifications = new Set<Notification>()

function normalizeForCompare(filePath: string): string {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const rel = path.relative(normalizeForCompare(baseDir), normalizeForCompare(targetPath))
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function sendProgress(event: ProgressEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vrt:progress', event)
  }
}

function resolveWindowIcon(): string | undefined {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'icon.png')]
    : [
        path.join(app.getAppPath(), 'build', 'icon.png'),
        path.join(__dirname, '../../build/icon.png')
      ]
  return candidates.find((candidate) => existsSync(candidate))
}

function isMainWindowInactive(): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false
  }
  return !mainWindow.isFocused() || mainWindow.isMinimized() || !mainWindow.isVisible()
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show()
  }
  mainWindow.flashFrame(false)
  mainWindow.focus()
}

function notifyIfInactive(body: string): void {
  if (!isMainWindowInactive()) {
    return
  }

  mainWindow?.flashFrame(true)

  if (!Notification.isSupported()) {
    return
  }

  const iconPath = resolveWindowIcon()
  const notification = new Notification({
    title: t('notification.title'),
    body,
    ...(iconPath ? { icon: iconPath } : {})
  })

  activeNotifications.add(notification)
  const cleanup = () => {
    activeNotifications.delete(notification)
  }

  notification.on('click', () => {
    focusMainWindow()
    cleanup()
  })
  notification.on('close', cleanup)
  notification.on('failed', cleanup)
  notification.show()
}

function createWindow(): void {
  const iconPath = resolveWindowIcon()
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    ...(iconPath ? { icon: iconPath } : {}),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  // Block unauthorized popups and external navigations in the app window
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL
    if (devUrl) {
      try {
        if (new URL(targetUrl).origin === new URL(devUrl).origin) {
          return
        }
      } catch {
        // Deny malformed URLs
      }
    }
    event.preventDefault()
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('focus', () => {
    mainWindow?.flashFrame(false)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('vrt:check-browser', async () => {
    return checkAvailableBrowser()
  })

  ipcMain.handle('vrt:select-output-dir', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    authorizedOutputDir = path.resolve(result.filePaths[0])
    return result.filePaths[0]
  })

  ipcMain.handle('vrt:crawl', async (_event, request: CrawlRequest) => {
    if (activeCrawlController) {
      activeCrawlController.abort()
    }
    const controller = new AbortController()
    activeCrawlController = controller
    try {
      const response = await crawlTwoSites(request, sendProgress, controller.signal)
      if (!response.cancelled && !controller.signal.aborted) {
        notifyIfInactive(t('notification.crawlDone'))
      }
      return response
    } catch (err) {
      if (!controller.signal.aborted) {
        notifyIfInactive(t('notification.error'))
      }
      throw err
    } finally {
      if (activeCrawlController === controller) {
        activeCrawlController = null
      }
    }
  })

  ipcMain.handle('vrt:cancel-crawl', async () => {
    activeCrawlController?.abort()
  })

  ipcMain.handle('vrt:run', async (_event, request: VrtRequest) => {
    if (activeVrtController) {
      activeVrtController.abort()
    }
    const controller = new AbortController()
    activeVrtController = controller
    try {
      const trimmedOutputDir = request.outputDir.trim()
      if (trimmedOutputDir) {
        authorizedOutputDir = path.resolve(trimmedOutputDir)
      }
      const response = await runVrtComparison(request, sendProgress, controller.signal)
      authorizedOutputDir = path.resolve(trimmedOutputDir)
      authorizedReportPath = path.resolve(response.reportPath)
      if (!response.cancelled && !controller.signal.aborted) {
        notifyIfInactive(t('notification.vrtDone'))
      }
      return response
    } catch (err) {
      if (!controller.signal.aborted) {
        notifyIfInactive(t('notification.error'))
      }
      throw err
    } finally {
      if (activeVrtController === controller) {
        activeVrtController = null
      }
    }
  })

  ipcMain.handle('vrt:cancel-run', async () => {
    activeVrtController?.abort()
  })

  ipcMain.handle('vrt:read-output-image', async (_event, outputDir: string, relativePath: string) => {
    if (!authorizedOutputDir) {
      throw new Error('Unauthorized output directory')
    }
    if (normalizeForCompare(outputDir) !== normalizeForCompare(authorizedOutputDir)) {
      throw new Error('Unauthorized output directory')
    }
    const screenshotsDir = path.join(authorizedOutputDir, 'screenshots')
    const resolvedTarget = path.resolve(authorizedOutputDir, relativePath)
    if (!isPathInsideDir(resolvedTarget, screenshotsDir)) {
      throw new Error('Invalid image path')
    }
    if (!resolvedTarget.toLowerCase().endsWith('.png')) {
      throw new Error('Only PNG images are supported')
    }
    const buf = await fs.readFile(resolvedTarget)
    return `data:image/png;base64,${buf.toString('base64')}`
  })

  ipcMain.handle('vrt:open-external-path', async (_event, targetPath: string) => {
    if (!targetPath) return
    const normalizedTarget = normalizeForCompare(targetPath)
    const allowedTargets = [authorizedOutputDir, authorizedReportPath]
      .filter((p): p is string => Boolean(p))
      .map(normalizeForCompare)

    if (!allowedTargets.includes(normalizedTarget)) {
      throw new Error('Unauthorized external path')
    }
    await shell.openPath(path.resolve(targetPath))
  })
}

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID)
}

app.whenReady().then(() => {
  registerIpcHandlers()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  activeCrawlController?.abort()
  activeVrtController?.abort()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
