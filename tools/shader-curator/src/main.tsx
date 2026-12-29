// Curator entry: fonts → styles → app.

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/bricolage-grotesque/400.css'
import '@fontsource/bricolage-grotesque/700.css'
import '@fontsource/jetbrains-mono/400.css'
import './curator.css'
import { CuratorApp } from './CuratorApp.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CuratorApp />
  </StrictMode>,
)
