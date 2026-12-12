// The one place an address is typed.
//
// There are two surfaces that ask for an account — the top bar's popover and
// home — and there must not be two ideas about what a valid address is, what
// happens to a half-typed one, or what the app says when it is wrong. So the
// field, the validation, and the error line are this component, and the two
// callers own only the copy around it.
//
// It validates on blur, not on every keystroke: a 42-character string is
// invalid for the first 41 of them, and an error that appears while you are
// still typing is the app calling you wrong before you are done.

import { useEffect, useRef, useState } from 'react'
import type { FormEvent, JSX, ReactNode } from 'react'
import { parseAddress } from '@/lib/address'
import { cn } from '@/lib/cn'

interface AddressFormProps {
  /** Given the normalized address — never the raw field text. */
  onSubmit: (address: string) => void
  /** Shown under the field while nothing is wrong. The error takes the same
   *  line, so the block never changes height. */
  hint?: ReactNode
  submitLabel?: string
  autoFocus?: boolean
  /** The FORM carries it, because a caller's tests submit this element. */
  testId?: string
}

export function AddressForm({
  onSubmit,
  hint,
  submitLabel = 'Add',
  autoFocus = false,
  testId,
}: AddressFormProps): JSX.Element {
  const [value, setValue] = useState('')
  const [touched, setTouched] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const parsed = parseAddress(value)
  const invalid = touched && value.trim() !== '' && parsed === null

  function submit(e: FormEvent): void {
    e.preventDefault()
    setTouched(true)
    if (parsed) onSubmit(parsed)
  }

  return (
    <form onSubmit={submit} data-testid={testId}>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          className={cn('field flex-1', invalid && 'field-invalid')}
          placeholder="0x0000000000000000000000000000000000000000"
          spellCheck={false}
          value={value}
          aria-label="Hyperliquid public address"
          aria-invalid={invalid}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setTouched(true)}
        />
        <button type="submit" className="btn btn-accent h-[26px]" disabled={!parsed}>
          {submitLabel}
        </button>
      </div>

      <div className="mt-2 h-4">
        {invalid ? (
          <span className="t-hint text-[rgb(var(--alert))]" role="alert">
            expected 0x followed by 40 hex characters
          </span>
        ) : (
          hint
        )}
      </div>
    </form>
  )
}
