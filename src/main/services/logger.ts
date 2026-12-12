import log from 'electron-log/main'
import { app } from 'electron'
import { join } from 'path'

// electron-log, configured once at boot. Renderer console output is piped in
// from main/index.ts rather than by initializing electron-log in the renderer,
// so the preload stays a pure contextBridge surface with no extra globals.

let initialized = false

export function initLogger(): void {
  if (initialized) return
  initialized = true

  log.transports.file.resolvePathFn = () => join(app.getPath('logs'), 'main.log')
  log.transports.file.level = 'debug'
  log.transports.file.maxSize = 5 * 1024 * 1024 // rotate at 5 MB
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {scope} {text}'

  log.transports.console.format = '{h}:{i}:{s} [{scope}] {text}'
  log.transports.console.level = 'info'

  log.initialize()

  log.errorHandler.startCatching({
    showDialog: false,
    onError({ error }) {
      log.scope('uncaught').error(error)
    },
  })

  log.scope('main').info(`logger ready — ${log.transports.file.getFile().path}`)
}

export function getLogger(scope?: string): ReturnType<typeof log.scope> {
  return scope ? log.scope(scope) : log
}

export function getLogPath(): string {
  return log.transports.file.getFile().path
}
