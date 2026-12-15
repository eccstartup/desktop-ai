import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { ChatApp } from './views/ChatApp'
import { PetApp } from './views/PetApp'
import { OverlayApp } from './views/OverlayApp'
import { SettingsApp } from './views/SettingsApp'
import { StageApp } from './views/StageApp'

const view = (location.hash.replace(/^#\/?/, '') || 'assistant').split('?')[0]
document.body.dataset.view = view

function Root() {
  if (view === 'overlay') return <OverlayApp />
  if (view === 'settings') return <SettingsApp />
  if (view === 'pet') return <PetApp />
  if (view === 'stage') return <StageApp />
  return <ChatApp />
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
