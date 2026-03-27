import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves from /e2e-doc-generator/ — set base so assets resolve correctly.
  // For local dev (npm run dev) this is overridden to '/' automatically.
  base: process.env.GITHUB_ACTIONS ? '/e2e-doc-generator/' : '/',
})
