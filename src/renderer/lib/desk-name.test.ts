import { describe, expect, it } from 'vitest'
import { deskNameFromChat, titleFromInstruction, uniqueDeskName } from './desk-name'

describe('uniqueDeskName', () => {
  it('keeps the name when nothing has claimed it', () => {
    expect(uniqueDeskName('FinSpace', [])).toBe('FinSpace')
    expect(uniqueDeskName('FinSpace', ['Morning Perps'])).toBe('FinSpace')
  })

  it('numbers a name that is already on the rail', () => {
    expect(uniqueDeskName('FinSpace', ['FinSpace'])).toBe('FinSpace 2')
    expect(uniqueDeskName('FinSpace', ['FinSpace', 'FinSpace 2'])).toBe('FinSpace 3')
  })

  it('numbers off the stem, so repeated saves do not stack suffixes', () => {
    // The live desk is called "FinSpace 2" because the last save named it that.
    expect(uniqueDeskName('FinSpace 2', ['FinSpace', 'FinSpace 2'])).toBe('FinSpace 3')
  })

  it('fills a gap left by a deleted desk rather than counting past it', () => {
    expect(uniqueDeskName('FinSpace 3', ['FinSpace', 'FinSpace 3'])).toBe('FinSpace 2')
  })

  it('treats case and surrounding space as the same name', () => {
    expect(uniqueDeskName('  FinSpace  ', ['finspace'])).toBe('FinSpace 2')
  })

  it('falls back when the workspace name is blank', () => {
    expect(uniqueDeskName('   ', [])).toBe('Untitled desk')
  })

  it('stays inside the 120-character cap, suffix included', () => {
    const long = 'x'.repeat(130)
    expect(uniqueDeskName(long, [])).toHaveLength(120)

    const numbered = uniqueDeskName(long, ['x'.repeat(120)])
    expect(numbered.length).toBeLessThanOrEqual(120)
    expect(numbered.endsWith(' 2')).toBe(true)
  })
})

describe('titleFromInstruction', () => {
  it('keeps a short request as it stands', () => {
    expect(titleFromInstruction('show me BTC funding next to the book')).toBe(
      'Show me BTC funding next to the book',
    )
  })

  it('drops the conversational lead-in, however it stacks', () => {
    expect(titleFromInstruction('hey claude, could you please add an order book')).toBe(
      'Add an order book',
    )
  })

  it('titles by the first clause, the way a commit is titled by its subject', () => {
    expect(
      titleFromInstruction('Add an order book. Then put the chart on the left.'),
    ).toBe('Add an order book')
  })

  it('collapses the whitespace a pasted request arrives with', () => {
    expect(titleFromInstruction('  add\n  an   order book  ')).toBe('Add an order book')
  })

  it('cuts long requests on a word boundary', () => {
    const title = titleFromInstruction(
      'set up a BTC desk with the chart, the order book, funding history and my positions',
    )
    expect(title.length).toBeLessThanOrEqual(49)
    expect(title.endsWith('…')).toBe(true)
    expect(title).toBe('Set up a BTC desk with the chart, the order…')
  })

  it('has nothing to offer for pleasantries alone', () => {
    expect(titleFromInstruction('please')).toBe('')
    expect(titleFromInstruction('   ')).toBe('')
  })
})

describe('deskNameFromChat', () => {
  const change = (name: string) => ({ kind: 'action', name, ok: true })
  const text = { kind: 'text' }

  it('falls back when the transcript is empty', () => {
    expect(deskNameFromChat([], 'FinSpace')).toBe('FinSpace')
  })

  it('names the desk after the request that last changed it', () => {
    const turns = [
      { instruction: 'add a chart', blocks: [change('create_window')] },
      { instruction: 'now add the order book', blocks: [text, change('create_window')] },
    ]
    expect(deskNameFromChat(turns, 'FinSpace')).toBe('Add the order book')
  })

  it('skips turns that changed nothing — a question is not a desk', () => {
    const turns = [
      { instruction: 'build me a BTC squeeze desk', blocks: [change('create_window')] },
      { instruction: "what's funding on BTC right now?", blocks: [text] },
      { instruction: 'and the state?', blocks: [change('get_workspace_state')] },
    ]
    expect(deskNameFromChat(turns, 'FinSpace')).toBe('Build me a BTC squeeze desk')
  })

  it('skips a turn whose only tool call failed', () => {
    const turns = [
      { instruction: 'add a chart', blocks: [change('create_window')] },
      { instruction: 'remove the ghost window', blocks: [{ kind: 'action', name: 'remove_window', ok: false }] },
    ]
    expect(deskNameFromChat(turns, 'FinSpace')).toBe('Add a chart')
  })

  it('defers to a name the user asked for by hand', () => {
    const turns = [
      { instruction: 'add a chart', blocks: [change('create_window')] },
      { instruction: 'call this one Squeeze Watch', blocks: [change('rename_workspace')] },
    ]
    // The rename already put the user's words on the workspace; the fallback IS
    // that name.
    expect(deskNameFromChat(turns, 'Squeeze Watch')).toBe('Squeeze Watch')
  })

  it('falls back when the shaping request has no title in it', () => {
    const turns = [{ instruction: 'ok please', blocks: [change('create_window')] }]
    expect(deskNameFromChat(turns, 'FinSpace')).toBe('FinSpace')
  })
})
