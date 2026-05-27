import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// GitHub Pages serves at https://USERNAME.github.io/KET-2/
// so the base path must match the repo name (case-sensitive).
export default defineConfig({
  plugins: [react()],
  base: '/KET-2/',
})
