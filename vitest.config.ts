import { resolve } from 'path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'happy-dom',
    globals: true,
    include: ['src/**/*.test.{ts,tsx}'],
  },
  resolve: {
    alias: {
      '@': resolve('src/renderer'),
      '@shared': resolve('src/shared'),
      // happy-dom has no canvas 2D context and does not resolve CSS custom
      // properties, so the real charting library throws on mount and takes
      // every test of every component AROUND it down with it. See the stub for
      // what this does and does not preserve.
      'lightweight-charts': resolve('src/renderer/test/lightweight-charts.stub.ts'),
    },
  },
})
