import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Conditional class names with later Tailwind utilities winning over earlier
 *  ones. Design-system classes (.panel, .btn …) pass through untouched — they
 *  are not Tailwind utilities, so twMerge never tries to dedupe them. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
