import { app, BrowserWindow, shell, session, nativeTheme } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { initLogger, getLogger } from './services/logger'
import { warmSettingsCache } from './services/settings'
import { registerIpcHandlers } from './ipc/handlers'
import { disposeMarket } from './ipc/market'

// Pin userData before app.setName(), because setName also drives the default
// userData directory — renaming afterwards would orphan settings.json and the
// saved workspaces under the old folder.
//
// FINSPACE_USERDATA points the whole store somewhere disposable. A screenshot
// or an end-to-end run then works against its own settings.json and its own
// saved workspaces, instead of reading — or worse, writing — the developer's.
const userDataOverride = process.env.FINSPACE_USERDATA
app.setPath('userData', userDataOverride ?? join(app.getPath('appData'), 'finspace'))
app.setName('FinSpace')

initLogger()
const logger = getLogger('main')

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    // A trading desk is a grid of windows; below this the grid stops being
    // readable, so the floor is a product decision rather than a guess.
    minWidth: 1280,
    minHeight: 800,
    show: false,
    // Minimal chrome, native controls kept. On Windows the overlay paints the
    // system buttons in our own panel colour instead of the default light
    // strip; on macOS the traffic lights are inset into the top bar. Either
    // way the renderer's top bar IS the titlebar (see .drag-region).
    titleBarStyle: 'hidden',
    ...(process.platform === 'win32'
      ? {
          titleBarOverlay: { color: '#181816', symbolColor: '#A5A098', height: 36 },
        }
      : { trafficLightPosition: { x: 12, y: 11 } }),
    // Opaque, and the same value as --bg, so there is no white flash between
    // window creation and first paint.
    backgroundColor: '#0F0F0E',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // Dark only in V1 — this also makes native menus, scrollbar fallbacks and
  // form controls render dark instead of fighting the theme.
  nativeTheme.themeSource = 'dark'

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Nothing in FinSpace opens a second window; external links (venue docs,
  // explorer pages) belong in the user's browser, not in an unchromed
  // Electron window with our preload attached.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Renderer console → the same log file as main, so a renderer error in a
  // packaged build is not lost with the devtools that never opened.
  // Electron 33 still emits the POSITIONAL form of this event; 35+ replaces it
  // with a details object whose `level` is a string, so this listener has to
  // change on that bump rather than merely compiling.
  const rendererLog = getLogger('renderer')
  mainWindow.webContents.on(
    'console-message',
    (_event, level: number, message: string, line: number, sourceId: string) => {
      const text = `${message} (${sourceId.split('/').pop() ?? ''}:${line})`
      if (level >= 3) rendererLog.error(text)
      else if (level === 2) rendererLog.warn(text)
      else rendererLog.info(text)
    },
  )

  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** Locked down only on the packaged path: the dev server needs inline scripts,
 *  eval and a websocket for HMR, and loosening the policy to fit dev would
 *  mean shipping the loose one. */
function applyContentSecurityPolicy(): void {
  if (process.env.ELECTRON_RENDERER_URL) return
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
            "font-src 'self'; img-src 'self' data:; connect-src 'self' https: wss:",
        ],
      },
    })
  })
}

// One workspace, one process: a second instance would fight the first over
// settings.json and the workspace files. An instance running against its own
// disposable userData shares neither, so it is exempt — otherwise a screenshot
// run silently exits whenever the developer has the app open, which is the
// only time anyone takes one.
if (!userDataOverride && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(async () => {
    await warmSettingsCache()
    applyContentSecurityPolicy()
    registerIpcHandlers()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })

    logger.info(`FinSpace ready — userData ${app.getPath('userData')}`)
  })

  // Upstream feeds outlive the windows that wanted them unless something says
  // otherwise, and an open websocket keeps the process alive after the last
  // window closes.
  app.on('will-quit', () => disposeMarket())

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
