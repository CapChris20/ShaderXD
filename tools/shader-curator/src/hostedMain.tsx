// Entry of the hosted build. Fonts come from hosted.html.

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './curator.css'
import { CuratorApp } from './CuratorApp.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CuratorApp />
  </StrictMode>,
)
