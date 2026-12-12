// The instruction box.
//
// Enter sends and Shift+Enter breaks the line, which is the convention every
// chat surface a trader has ever used already follows — getting it backwards
// costs one lost instruction per user before they learn.
//
// While a turn is in flight the textarea is disabled and the send button
// becomes a stop. That is one control, not two: a rail that grows a second
// button mid-turn moves the first one out from under the cursor.

import { useState } from 'react'
import type { FormEvent, JSX, KeyboardEvent, RefObject } from 'react'
import { cn } from '../../lib/cn'

interface ComposerProps {
  /** True from the moment the instruction is handed to main until the turn
   *  settles. Everything visible about the in-flight state derives from it. */
  busy: boolean
  onSend: (message: string) => void
  onCancel: () => void
  /** Home's copy of this box. The same protocol at a different size — it is
   *  the first thing on an otherwise empty screen there, rather than the last
   *  thing in a rail. Nothing about sending changes, and that is the point of
   *  reusing the component instead of writing a second one. */
  hero?: boolean
  placeholder?: string
  /**
   * A handle on the textarea, for `Ctrl+Enter`.
   *
   * A real reference rather than a `querySelector` on the test id. The cheap
   * version works today and keeps working, which is the problem: it makes
   * `data-testid="agent-input"` load-bearing in production, and a test id you
   * cannot rename has stopped being a test id.
   */
  inputRef?: RefObject<HTMLTextAreaElement | null>
}

export function Composer({
  busy,
  onSend,
  onCancel,
  hero = false,
  placeholder = 'Build me a BTC perpetuals workspace',
  inputRef,
}: ComposerProps): JSX.Element {
  const [value, setValue] = useState('')

  function submit(e?: FormEvent): void {
    e?.preventDefault()
    const message = value.trim()
    if (busy || message === '') return
    // Cleared before the turn is opened, not after it resolves: the user is
    // already typing the next thing by then.
    setValue('')
    onSend(message)
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // `isComposing` guards IME input — an enter that commits a candidate is not
    // an enter that sends.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    submit()
  }

  return (
    <form onSubmit={submit} data-testid="agent-composer">
      <div className={cn('panel bg-[rgb(var(--bg))] p-2', hero && 'p-3')}>
        <textarea
          ref={inputRef}
          className={cn(
            't-body w-full resize-none border-0 bg-transparent p-0 text-[rgb(var(--fg))] outline-none placeholder:text-[rgb(var(--fg-faint))] disabled:text-[rgb(var(--fg-muted))]',
            hero ? 'h-[72px] text-[15px]' : 'h-16',
          )}
          placeholder={placeholder}
          aria-label="Agent instruction"
          spellCheck={false}
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          data-testid="agent-input"
        />

        <div className="mt-1 flex items-center gap-2">
          <span className="t-hint truncate">
            {busy ? '(working — the desk updates as it goes)' : '(enter sends — shift+enter newline)'}
          </span>
          <div className="flex-1" />

          {busy ? (
            <button type="button" className="btn" onClick={onCancel} data-testid="agent-cancel">
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn-accent"
              disabled={value.trim() === ''}
              data-testid="agent-send"
            >
              Send
            </button>
          )}
        </div>
      </div>
    </form>
  )
}
