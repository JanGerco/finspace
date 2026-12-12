import type { FinSpaceApi } from './api-types'

/** Types the renderer's `window.api`. The surface itself is declared in
 *  ./api-types, which main and preload import directly. */
declare global {
  interface Window {
    api: FinSpaceApi
  }
}

export {}
