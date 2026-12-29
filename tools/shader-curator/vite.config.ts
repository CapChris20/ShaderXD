import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const SOURCE_DIR = path.join(import.meta.dirname, 'src')

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  // The hosted build has no server, so it reads files instead.
  ...(mode === 'hosted' && {
    resolve: { alias: [{ find: './curatorApi.ts', replacement: path.join(SOURCE_DIR, 'hostedApi.ts') }] },
    build: { rollupOptions: { input: path.join(SOURCE_DIR, 'hostedMain.tsx') } },
  }),
}))
