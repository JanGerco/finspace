import { describe, expect, it } from 'vitest'
import { workspaceToolDefinitions } from '@shared/workspace'

// The shared module keeps the tool shape STRUCTURAL so the renderer can import
// it without the SDK. That means TypeScript cannot tell us whether what we hand
// the API is actually a valid tool — so assert the wire shape here, where the
// SDK boundary is.
describe('tool definitions are valid Anthropic tools', () => {
  const defs = workspaceToolDefinitions()

  it('exposes the whole tool surface', () => {
    expect(defs.length).toBeGreaterThanOrEqual(9)
    expect(defs.map((d) => d.name)).toContain('set_window_context_binding')
  })

  it('every schema is a JSON Schema object, which the API requires', () => {
    for (const d of defs) {
      expect(d.input_schema, d.name).toMatchObject({ type: 'object' })
      expect(typeof d.description, d.name).toBe('string')
      expect(d.description.length, d.name).toBeGreaterThan(20)
    }
  })

  it('drops $schema, which the API rejects inside input_schema', () => {
    for (const d of defs) {
      expect(d.input_schema).not.toHaveProperty('$schema')
    }
  })
})
