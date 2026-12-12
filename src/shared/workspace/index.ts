// The workspace protocol — public surface.
//
// The rest of the app imports from here and nowhere deeper. Anything not re-exported
// below is an implementation detail and may move.
//
// This module is pure TypeScript: no electron, no react, nothing from src/main
// or src/renderer. It is loaded in the main process (where the agent loop runs)
// and in the renderer (where the store lives), and must stay importable by both.

/* ------------------------------------------------------------------ types */
export type {
  TradesConfig,
  ChartConfig,
  DerivativesConfig,
  DerivativesMode,
  FinancialWindow,
  FinancialWindowType,
  MarketStatsConfig,
  OrderbookConfig,
  PositionsConfig,
  ResolvedWindowContext,
  SerializedWorkspace,
  WindowConfigFor,
  WindowContextBinding,
  WindowPosition,
  Workspace,
  WorkspaceContext,
  WorkspaceSummary,
} from './types'

export {
  DEFAULT_WINDOW_SIZE,
  MAX_WINDOWS,
  MIN_WINDOW_SIZE,
  WINDOW_TYPE_LABELS,
} from './types'

/* ---------------------------------------------------------------- schemas */
export {
  FINANCIAL_WINDOW_TYPES,
  SYMBOL_SCOPED_WINDOW_TYPES,
  isSymbolScopedWindowType,
  symbolScopedWindowTypeSchema,
  GRID_COLS,
  GRID_MAX_ROWS,
  GRID_VIEWPORT_ROWS,
  SCHEMA_VERSION,
  chartConfigSchema,
  derivativesConfigSchema,
  financialWindowSchema,
  financialWindowTypeSchema,
  marketStatsConfigSchema,
  orderbookConfigSchema,
  positionsConfigSchema,
  serializedWorkspaceSchema,
  windowContextBindingSchema,
  windowPositionSchema,
  workspaceContextSchema,
  workspaceSchema,
  workspaceSummarySchema,
  WINDOW_CONFIG_SCHEMAS,
} from './schemas'

/* ---------------------------------------------------------------- context */
export {
  defaultContextBinding,
  describeWindow,
  isSymbolPinned,
  isTimeframePinned,
  resolveWindowContext,
} from './context'

/* ----------------------------------------------------------------- layout */
export type { LayoutHint, LayoutTemplate, Seam, SplitSide } from './layout'
export {
  deskRows,
  enforceMinimumSize,
  findSeams,
  findSlot,
  fitsGrid,
  generateLayout,
  isLayoutTemplate,
  isOverlapFree,
  LAYOUT_TEMPLATES,
  LAYOUT_TEMPLATE_LABELS,
  meetsMinimumSize,
  moveSeam,
  resolveOverlaps,
  seamPosition,
  settlePosition,
  splitSlot,
  templateSlots,
  tileLayout,
} from './layout'

/* ----------------------------------------------------------------- errors */
export type { WorkspaceError, WorkspaceErrorCode, WorkspaceErrorIssue } from './errors'
export { workspaceError } from './errors'

/* ---------------------------------------------------------------- reducer */
export type {
  CreateWindowInput,
  CreateWorkspaceOptions,
  ForkWorkspaceOptions,
  ReducerOptions,
  ReducerOrigin,
  InsertWindowBesideArgs,
  ResizeSeamArgs,
  SwapWindowsArgs,
  TileWorkspaceArgs,
  ToolFailure,
  ToolOutcome,
  ToolResult,
  ToolSuccess,
} from './reducer'

export {
  applyToolCall,
  arrangeWorkspace,
  compareSymbol,
  configureWindow,
  createDefaultWorkspace,
  createWindow,
  createWorkspace,
  forkWorkspace,
  insertWindowBeside,
  listSymbolsResult,
  moveWindow,
  removeWindow,
  renameWorkspace,
  resizeSeam,
  resizeWindow,
  setWindowContextBinding,
  setWorkspaceContext,
  swapWindows,
  tileWorkspace,
} from './reducer'

/* ------------------------------------------------------------------ tools */
export type {
  ArrangeWorkspaceArgs,
  CompareSymbolArgs,
  ConfigureWindowArgs,
  CreateWindowArgs,
  ListSymbolsArgs,
  MoveWindowArgs,
  RemoveWindowArgs,
  RenameWorkspaceArgs,
  ResizeWindowArgs,
  SetWindowContextBindingArgs,
  SetWorkspaceContextArgs,
  ToolCall,
  ToolDefinition,
  ToolName,
} from './tools'

export { isToolName, TOOL_ARG_SCHEMAS, TOOL_NAMES, toJsonSchema, workspaceToolDefinitions } from './tools'

/* --------------------------------------------------------------- commands */
// The command registry. Shared rather than renderer-only because
// a future help surface, and telemetry keyed on `Command.id`, read the same
// list the palette does.
export type { Command, CommandContext, CommandGroup } from './commands'
export {
  availableCommands,
  boundCommands,
  commandById,
  commandForHotkey,
  COMMANDS,
  marketCommands,
  COMMAND_GROUP_LABELS,
  COMMAND_GROUPS,
  COMMAND_TOOLS,
  focusedWindow,
  PALETTE_EXCLUDED_TOOLS,
  searchCommands,
  WINDOW_TYPE_ALIASES,
} from './commands'

/* ------------------------------------------------------------ agent state */
export type { AgentWindowView, AgentWorkspaceState, WindowRegion } from './agent-state'
export { getAgentWorkspaceState } from './agent-state'

/* ------------------------------------------------------------ persistence */
export type { DeserializeResult } from './persistence'
export {
  deserializeWorkspace,
  serializeWorkspace,
  summarize,
  toSerializable,
  validateWorkspace,
} from './persistence'
