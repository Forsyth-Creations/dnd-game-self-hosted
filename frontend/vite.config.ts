import { defineConfig } from 'vite'

// The built app is embedded into the ESP32 firmware and served from stable,
// hardcoded paths (`/assets/app.js`, `/assets/app.css` — see
// backend/firmware/src/assets.rs). So emit short, unhashed names instead of
// Vite's default content-hashed ones. Cache-busting isn't a concern on a LAN
// party server that ships the frontend inside the firmware.
export default defineConfig({
  server: {
    port: 5173,
    // During `ciabatta dev` the app is served by Vite (with HMR) on :5173, but the
    // API lives on the Rust host server. Proxy `/api/*` there so the frontend
    // uses the same relative paths it will on the device. Override the target
    // with DND_API if the backend runs elsewhere.
    proxy: {
      '/api': {
        target: process.env.DND_API || 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: (info) => {
          const name = info.names?.[0] ?? ''
          if (name.endsWith('.css')) return 'assets/app.css'
          return 'assets/[name][extname]'
        },
      },
    },
  },
})
