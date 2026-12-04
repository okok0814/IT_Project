import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const backendTarget = process.env.BACKEND_URL || 'http://127.0.0.1:5000'
const proxy = { '/api': backendTarget, '/dataset2': backendTarget }

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { entries: ['index.html'] },
  server: {
    // Keep model files, the Python environment and saved reports out of the dev watcher.
    watch: {
      ignored: ['**/.cache/**', '**/.venv/**', '**/docs/**', '**/embeddings/**', '**/logs/**', '**/notebooks/**'],
    },
    proxy,
  },
  preview: { proxy },
})
