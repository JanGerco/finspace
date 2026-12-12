// The one build-time constant the renderer reads, declared rather than imported.
//
// Vite substitutes `import.meta.env.DEV` textually: `true` under
// `electron-vite dev`, the literal `false` in the bundle that ships. TypeScript
// knows nothing about that, so `import.meta` needs the shape describing.
//
// This is a hand-written declaration rather than the usual
// `/// <reference types="vite/client" />` on purpose. That reference would also
// bring in ambient module declarations for every CSS file, image, worker and
// `?raw` import Vite can handle — typing for a hundred imports this app does not
// make, in order to type one property it does. Declaring the one property keeps
// the surface honest: anything else off `import.meta.env` is a compile error
// here until someone writes down why they need it.
//
// (It merges with `vite/client`'s own declarations if that reference is ever
// added, so this is not a fork of them.)

interface ImportMetaEnv {
  /** True in a dev run, false in a packaged build. The only signal the renderer
   *  has for dev-vs-packaged, and the reason it needs one is in
   *  components/market/VenueOutage.tsx: advice that is true in `npm run dev` is
   *  a lie in a build a trader installed. */
  readonly DEV: boolean
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
