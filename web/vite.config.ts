import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const backendUrl = process.env.VITE_BACKEND_URL || 'http://localhost:8080'

const LICENSES_FILE = 'third-party-licenses.txt'

// build.license only covers bundled JavaScript; Tailwind ends up in the CSS.
const tailwindLicense = (): Plugin => ({
  name: 'tailwind-license',
  apply: 'build',
  writeBundle({ dir }) {
    if (!dir) return
    const text = readFileSync('node_modules/tailwindcss/LICENSE', 'utf8')
    appendFileSync(join(dir, LICENSES_FILE), `\n## tailwindcss (MIT)\n\n${text}`)
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), tailwindLicense()],
  build: { license: { fileName: LICENSES_FILE } },
  server: {
    proxy: {
      '/api': {
        target: backendUrl,
        changeOrigin: true,
      },
      '/ws': {
        target: backendUrl,
        ws: true,
        changeOrigin: true,
      },
    },
  },
})
