import { describe, expect, it } from 'vitest'
import { SYMBOL_PATTERN, TIMEFRAMES } from '../primitives'
import {
  applyToolCall,
  FINANCIAL_WINDOW_TYPES,
  LAYOUT_TEMPLATES,
  isToolName,
  SYMBOL_SCOPED_WINDOW_TYPES,
  TOOL_ARG_SCHEMAS,
  TOOL_NAMES,
  toJsonSchema,
  WINDOW_CONFIG_SCHEMAS,
  workspaceToolDefinitions,
} from './index'
import { workspaceWith } from './test-support'

const tools = workspaceToolDefinitions()

describe('tool definitions', () => {
  it('covers the full tool list', () => {
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES])
    for (const required of [
      'get_workspace_state',
      'create_window',
      'remove_window',
      'configure_window',
      'move_window',
      'resize_window',
      'set_workspace_context',
      'set_window_context_binding',
      'rename_workspace',
    ]) {
      expect(TOOL_NAMES).toContain(required)
    }
  })

  it('every tool has an object input_schema the Anthropic API will accept', () => {
    for (const tool of tools) {
      expect(tool.input_schema['type']).toBe('object')
      expect(tool.input_schema['$schema']).toBeUndefined()
      expect(tool.description.length).toBeGreaterThan(20)
    }
  })

  it('every tool name dispatches — no schema without a reducer branch', () => {
    const workspace = workspaceWith({ type: 'chart' })
    for (const name of TOOL_NAMES) {
      const outcome = applyToolCall(workspace, { name, input: {} })
      // Either it ran, or it complained about arguments. What it must never do
      // is come back UNKNOWN_TOOL for a name we publish to the model.
      if (!outcome.result.ok) expect(outcome.result.error).not.toBe('UNKNOWN_TOOL')
    }
  })

  // The list is spelled out in schemas.ts because a .filter() erases the literal
  // types z.enum needs. This is what stops it drifting from the configs.
  it('offers compare_symbol exactly the types whose config accepts a symbol', () => {
    const acceptsSymbol = FINANCIAL_WINDOW_TYPES.filter(
      (type) => WINDOW_CONFIG_SCHEMAS[type].safeParse({ symbol: 'ETH' }).success,
    )
    expect([...SYMBOL_SCOPED_WINDOW_TYPES].sort()).toEqual([...acceptsSymbol].sort())
    expect(SYMBOL_SCOPED_WINDOW_TYPES).not.toContain('positions')
  })

  it('constrains the model to the supported window types', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.create_window)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>
    expect(properties['type']!['enum']).toEqual([...FINANCIAL_WINDOW_TYPES])
  })

  it('constrains the model to the supported timeframes, and to a ticker SHAPE', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.set_workspace_context)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>

    // This used to assert `symbol.enum` was `[...SYMBOLS]`. There is no such
    // tuple any more and there could not be a useful enum here anyway — the
    // venue lists several hundred markets and a JSON Schema is not where they
    // go (`docs/design/symbol-universe.md`, section 3). What the model gets instead is
    // the shape, plus `list_symbols` to ask with.
    expect(properties['symbol']!['enum']).toBeUndefined()
    expect(properties['symbol']!['pattern']).toBe(SYMBOL_PATTERN.source)

    expect(properties['timeframe']!['enum']).toEqual([...TIMEFRAMES])
  })

  it('gives the model a way to ASK what exists, with an optional query', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.list_symbols)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>

    expect(Object.keys(properties)).toEqual(['query'])
    expect(schema['required']).toBeUndefined()
    expect(typeof properties['query']!['description']).toBe('string')
  })

  it('shows the model which config keys belong to which window type', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.create_window)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>
    const variants = properties['config']!['anyOf'] as Record<string, unknown>[]
    const keys = variants.flatMap((v) => Object.keys(v['properties'] ?? {}))
    expect(new Set(keys)).toEqual(
      new Set(['symbol', 'timeframe', 'depth', 'mode', 'followsWorkspaceSymbol', 'limit']),
    )
  })

  it('renders defaults on the input side, so the model may omit them', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.create_window)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>
    const variants = properties['config']!['anyOf'] as Record<string, unknown>[]
    const orderbook = variants.find(
      (v) => (v['properties'] as Record<string, unknown> | undefined)?.['depth'] !== undefined,
    )
    const depth = (orderbook!['properties'] as Record<string, Record<string, unknown>>)['depth']!
    expect(depth['default']).toBe(20)
    expect(orderbook!['required']).toBeUndefined()
  })

  it('tells the model to leave geometry to the layout engine', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.create_window)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>
    expect(String(properties['position']!['description'])).toContain('Omit this')
  })

  it('is stable across calls — the same tool array every turn', () => {
    expect(workspaceToolDefinitions()).toEqual(tools)
  })

  it('publishes the tools behind tiling and seam resize', () => {
    expect(TOOL_NAMES).toContain('tile_workspace')
    expect(TOOL_NAMES).toContain('resize_seam')
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['tile_workspace', 'resize_seam']))
  })

  it('offers tile_workspace the templates layout.ts actually has, and no others', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.tile_workspace)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>
    expect(properties['template']!['enum']).toEqual([...LAYOUT_TEMPLATES])
  })

  it('asks for a seam the way the desk state describes one', () => {
    const schema = toJsonSchema(TOOL_ARG_SCHEMAS.resize_seam)
    const properties = schema['properties'] as Record<string, Record<string, unknown>>
    expect(Object.keys(properties).sort()).toEqual(['at', 'axis', 'from', 'target', 'to'])
    expect(properties['axis']!['enum']).toEqual(['x', 'y'])
  })
})

/*
 * The descriptions ARE the defect (KNOWN-ISSUES 1). Across six live runs the
 * model was asked to make the chart bigger and called `arrange_workspace` every
 * time, because two sentences in this file told it to. These tests name those
 * sentences literally: they are the thing that was wrong, and a test that only
 * checked "there is a description" was green throughout.
 */
describe('the steer between one window and the whole desk', () => {
  const describes = (name: string): string => tools.find((t) => t.name === name)!.description

  it('no longer sends a single-window request to arrange_workspace', () => {
    expect(describes('move_window')).not.toContain('Rarely the right tool')
    expect(describes('resize_window')).not.toContain('arrange_workspace is usually better')
  })

  it('gives resize_window and move_window the case they own, by name', () => {
    expect(describes('resize_window')).toContain('make the chart bigger')
    expect(describes('move_window')).toContain('ONE named window')
  })

  it('sends the whole-desk case the other way, so the three agree', () => {
    // The converse steer: arrange_workspace has to decline the single window,
    // or the two descriptions merely compete.
    const arrange = describes('arrange_workspace')
    expect(arrange).toContain('resize_window')
    expect(arrange).toContain('move_window')
    expect(arrange).toContain('WHOLE')
  })

  it('warns that a resize which changes nothing is refused', () => {
    expect(describes('resize_window')).toContain('refused')
    expect(describes('move_window')).toContain('REFUSED')
  })
})

describe('isToolName', () => {
  it('accepts the published names and nothing else', () => {
    for (const name of TOOL_NAMES) expect(isToolName(name)).toBe(true)
    for (const name of ['', 'create', 'createWindow', 42, null, undefined]) {
      expect(isToolName(name)).toBe(false)
    }
  })
})
