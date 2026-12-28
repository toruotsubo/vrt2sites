import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  session,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import { existsSync, statSync } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  resolveLocaleFromPreference,
  setLocale,
  t,
  type LanguagePreference
} from '../locales'
import { MAX_PAGES_JSON_BYTES, parsePagesJson, SAMPLE_PAGES_JSON } from '../shared/pagesJson'
import type { CrawlRequest, ProgressEvent, VrtRequest } from '../shared/types'
import { checkAvailableBrowser } from './browser'
import { crawlTwoSites } from './crawler'
import { TaskbarProgressController } from './taskbarProgress'
import { runVrtComparison, validateOutputDirectory } from './vrtRunner'

const APP_USER_MODEL_ID = 'com.vrt2sites.app'
const PORTABLE_APP_USER_MODEL_ID = 'com.vrt2sites.app.portable'

let mainWindow: BrowserWindow | null = null
let activeCrawlController: AbortController | null = null
let activeVrtController: AbortController | null = null
let authorizedOutputDir: string | null = null
let authorizedReportPath: string | null = null
const activeNotifications = new Set<Notification>()
const taskbarProgress = new TaskbarProgressController(() => mainWindow)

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

function resolveDevRendererUrl(): string | null {
  if (app.isPackaged) {
    return null
  }
  const raw = process.env.ELECTRON_RENDERER_URL?.trim()
  if (!raw) {
    return null
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    const host = parsed.hostname.toLowerCase()
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}

function getExpectedRendererFilePath(): string {
  return path.join(__dirname, '../renderer/index.html')
}

function isTrustedIpcSender(event: IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false
  }
  if (event.sender !== mainWindow.webContents) {
    return false
  }
  const senderFrame = event.senderFrame
  if (!senderFrame || senderFrame !== mainWindow.webContents.mainFrame) {
    return false
  }

  const frameUrl = senderFrame.url
  const devUrl = resolveDevRendererUrl()
  if (devUrl) {
    try {
      return new URL(frameUrl).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }

  if (!frameUrl.startsWith('file://')) {
    return false
  }
  try {
    const actualFile = fileURLToPath(frameUrl)
    return normalizeForCompare(actualFile) === normalizeForCompare(getExpectedRendererFilePath())
  } catch {
    return false
  }
}

function handleTrustedIpc<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error('Unauthorized IPC sender')
    }
    return handler(event, ...(args as TArgs))
  })
}

function resolvePortableExecutablePath(): string | undefined {
  const portableExe = process.env.PORTABLE_EXECUTABLE_FILE?.trim()
  if (!portableExe || portableExe.includes('"')) {
    return undefined
  }
  const resolved = path.resolve(portableExe)
  if (!resolved.toLowerCase().endsWith('.exe')) {
    return undefined
  }
  try {
    if (statSync(resolved).isFile()) {
      return resolved
    }
  } catch {
    // Ignore inaccessible path
  }
  return undefined
}

function resolveAppUserModelId(): string {
  if (!app.isPackaged) {
    return process.execPath
  }
  if (process.env.PORTABLE_EXECUTABLE_FILE) {
    return PORTABLE_APP_USER_MODEL_ID
  }
  return APP_USER_MODEL_ID
}

function resolveIconPath(preferIco: boolean): string | undefined {
  const names = preferIco ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico']
  const baseDirs = app.isPackaged
    ? [process.resourcesPath]
    : [path.join(app.getAppPath(), 'build'), path.join(__dirname, '../../build')]

  for (const name of names) {
    for (const dir of baseDirs) {
      const candidate = path.join(dir, name)
      if (existsSync(candidate)) {
        return candidate
      }
    }
  }
  return undefined
}

function loadWindowIcon(): Electron.NativeImage | undefined {
  const preferred = resolveIconPath(process.platform === 'win32')
  const fallback = resolveIconPath(false)
  const candidates = [preferred, fallback].filter(
    (p, i, arr): p is string => Boolean(p) && arr.indexOf(p) === i
  )

  for (const iconPath of candidates) {
    const image = nativeImage.createFromPath(iconPath)
    if (!image.isEmpty()) {
      return image
    }
  }
  return undefined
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
  taskbarProgress.clearError()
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

  const iconPath = resolveIconPath(false)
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
  const windowIcon = loadWindowIcon()
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 700,
    ...(windowIcon ? { icon: windowIcon } : {}),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (process.platform === 'win32') {
    if (windowIcon) {
      mainWindow.setIcon(windowIcon)
    }
    if (app.isPackaged && process.env.PORTABLE_EXECUTABLE_FILE) {
      const portableExe = resolvePortableExecutablePath()
      const icoPath = resolveIconPath(true)
      const appIconPath = portableExe ?? icoPath ?? process.execPath
      mainWindow.setAppDetails({
        appId: PORTABLE_APP_USER_MODEL_ID,
        appIconPath,
        appIconIndex: 0,
        ...(portableExe ? { relaunchCommand: `"${portableExe}"` } : {}),
        relaunchDisplayName: app.getName()
      })
    }
  }

  // Block unauthorized popups, webviews, and external navigations in the app window
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = resolveDevRendererUrl()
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
    taskbarProgress.clearError()
  })

  mainWindow.on('closed', () => {
    taskbarProgress.reset()
    mainWindow = null
  })

  const devUrl = resolveDevRendererUrl()
  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(getExpectedRendererFilePath())
  }
}

function registerIpcHandlers(): void {
  handleTrustedIpc('vrt:check-browser', async () => {
    return checkAvailableBrowser()
  })

  handleTrustedIpc('vrt:set-language', async (_event, preference: LanguagePreference) => {
    const safePreference: LanguagePreference =
      preference === 'ja' || preference === 'en' ? preference : 'auto'
    const resolved = resolveLocaleFromPreference(safePreference, app.getLocale())
    setLocale(resolved)
    return resolved
  })

  handleTrustedIpc('vrt:select-output-dir', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      defaultPath: app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const safeDir = validateOutputDirectory(result.filePaths[0])
    authorizedOutputDir = safeDir
    return safeDir
  })

  handleTrustedIpc('vrt:load-pages-json', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      defaultPath: app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const filePath = result.filePaths[0]
    const stat = await fs.stat(filePath)
    if (stat.size > MAX_PAGES_JSON_BYTES) {
      throw new Error(
        t('errors.json.fileTooLarge', {
          maxMb: Math.round(MAX_PAGES_JSON_BYTES / (1024 * 1024))
        })
      )
    }
    const rawText = await fs.readFile(filePath, 'utf-8')
    const pages = parsePagesJson(rawText)
    return {
      filePath,
      fileName: path.basename(filePath),
      pages
    }
  })

  handleTrustedIpc('vrt:save-sample-pages-json', async () => {
    const result = await dialog.showSaveDialog(mainWindow ?? undefined!, {
      defaultPath: path.join(app.getPath('documents'), 'pages.json'),
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) {
      return null
    }
    await fs.writeFile(result.filePath, SAMPLE_PAGES_JSON, 'utf-8')
    return result.filePath
  })

  handleTrustedIpc('vrt:crawl', async (_event, request: CrawlRequest) => {
    if (activeCrawlController) {
      activeCrawlController.abort()
    }
    const controller = new AbortController()
    activeCrawlController = controller
    taskbarProgress.startIndeterminate()
    let keptErrorState = false
    const onCrawlProgress = (event: ProgressEvent): void => {
      sendProgress(event)
      if (activeCrawlController === controller && !controller.signal.aborted) {
        taskbarProgress.update(event)
      }
    }
    try {
      const response = await crawlTwoSites(request, onCrawlProgress, controller.signal)
      if (!response.cancelled && !controller.signal.aborted) {
        notifyIfInactive(t('notification.crawlDone'))
      }
      return response
    } catch (err) {
      if (!controller.signal.aborted) {
        const inactive = isMainWindowInactive()
        if (activeCrawlController === controller) {
          taskbarProgress.showError(inactive)
          keptErrorState = true
        }
        notifyIfInactive(t('notification.error'))
      }
      throw err
    } finally {
      if (activeCrawlController === controller) {
        activeCrawlController = null
        if (!keptErrorState && !activeVrtController) {
          taskbarProgress.clear()
        }
      }
    }
  })

  handleTrustedIpc('vrt:cancel-crawl', async () => {
    activeCrawlController?.abort()
  })

  handleTrustedIpc('vrt:run', async (_event, request: VrtRequest) => {
    if (activeVrtController) {
      activeVrtController.abort()
    }
    const controller = new AbortController()
    activeVrtController = controller
    taskbarProgress.startIndeterminate()
    let keptErrorState = false
    const onVrtProgress = (event: ProgressEvent): void => {
      sendProgress(event)
      if (activeVrtController === controller && !controller.signal.aborted) {
        taskbarProgress.update(event)
      }
    }
    try {
      const safeOutputDir = validateOutputDirectory(request.outputDir)
      const response = await runVrtComparison(
        { ...request, outputDir: safeOutputDir },
        onVrtProgress,
        controller.signal
      )
      authorizedOutputDir = safeOutputDir
      authorizedReportPath = path.resolve(response.reportPath)
      if (!response.cancelled && !controller.signal.aborted) {
        notifyIfInactive(t('notification.vrtDone'))
      }
      return response
    } catch (err) {
      if (!controller.signal.aborted) {
        const inactive = isMainWindowInactive()
        if (activeVrtController === controller) {
          taskbarProgress.showError(inactive)
          keptErrorState = true
        }
        notifyIfInactive(t('notification.error'))
      }
      throw err
    } finally {
      if (activeVrtController === controller) {
        activeVrtController = null
        if (!keptErrorState && !activeCrawlController) {
          taskbarProgress.clear()
        }
      }
    }
  })

  handleTrustedIpc('vrt:cancel-run', async () => {
    activeVrtController?.abort()
  })

  handleTrustedIpc('vrt:read-output-image', async (_event, outputDir: string, relativePath: string) => {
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
    const [realScreenshotsDir, realTarget] = await Promise.all([
      fs.realpath(screenshotsDir),
      fs.realpath(resolvedTarget)
    ])
    if (!isPathInsideDir(realTarget, realScreenshotsDir)) {
      throw new Error('Invalid image path')
    }
    const buf = await fs.readFile(realTarget)
    return `data:image/png;base64,${buf.toString('base64')}`
  })

  handleTrustedIpc('vrt:open-external-path', async (_event, targetPath: string) => {
    if (!targetPath || targetPath.trim().startsWith('\\\\') || targetPath.trim().startsWith('//')) {
      return
    }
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
  app.setAppUserModelId(resolveAppUserModelId())
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })
  session.defaultSession.setPermissionCheckHandler(() => false)
  setLocale(resolveLocaleFromPreference('auto', app.getLocale()))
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
