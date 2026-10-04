import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    // Same paths as nginx in Docker, so the app always talks to its own origin
    proxy: {
      '/api/ai': { target: 'http://localhost:8000', changeOrigin: true },
      '/api': { target: 'http://localhost:5001', changeOrigin: true },
      '/socket.io': { target: 'http://localhost:5001', ws: true, changeOrigin: true },
    },
    watch: {
      // Use native watchers (faster on macOS) now that we are outside iCloud
      usePolling: false,
    },
    hmr: {
      overlay: true,
    },
  },
  build: {
    chunkSizeWarningLimit: 1000,
  },
})

