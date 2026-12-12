// electron-log/main, replaced by console.
//
// Not because logging is under test, but because it is not: the real transport
// resolves its file path through `app.getPath('logs')` and initialises an
// Electron IPC bridge at import time. Routing it to stdout instead has a
// second, useful effect — `src/main/ipc/agent.ts` logs every tool call as it is
// applied, so the run's console IS the tool-call sequence the run wants to see.

type Method = 'info' | 'warn' | 'error' | 'debug' | 'verbose' | 'silly'

export interface Scoped {
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
  verbose: (...args: unknown[]) => void
  silly: (...args: unknown[]) => void
}

/** Quiet by default: the report is the output, and the provider layer is
 *  chatty. FINSPACE_E2E_VERBOSE=1 turns the main-process log back on. */
const VERBOSE = process.env.FINSPACE_E2E_VERBOSE === '1'

const LEVEL_PREFIX: Record<Method, string> = {
  info: '·',
  warn: '!',
  error: 'x',
  debug: ' ',
  verbose: ' ',
  silly: ' ',
}

/** Lines the run always wants, whatever the verbosity: the agent's tool calls
 *  and the turn summary. Matched on the scope, not the text. */
const ALWAYS: ReadonlySet<string> = new Set(['agent'])

function make(scope: string): Scoped {
  const emit =
    (level: Method) =>
    (...args: unknown[]): void => {
      if (!VERBOSE && !ALWAYS.has(scope) && level !== 'error') return
      const text = args
        .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a)))
        .join(' ')
      console.log(`    ${LEVEL_PREFIX[level]} [${scope}] ${text}`)
    }
  return {
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
    debug: emit('debug'),
    verbose: emit('verbose'),
    silly: emit('silly'),
  }
}

const root = {
  ...make('main'),
  scope: (name: string): Scoped => make(name),
  initialize: (): void => {},
  transports: {
    file: {
      level: 'debug' as const,
      maxSize: 0,
      format: '',
      resolvePathFn: (): string => '',
      getFile: (): { path: string } => ({ path: '<console>' }),
    },
    console: { level: 'info' as const, format: '' },
  },
  errorHandler: { startCatching: (): void => {} },
}

export default root
