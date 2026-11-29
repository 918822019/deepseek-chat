import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { ensureKatex } from './services/markdown/katex.js'
import { refreshModelKey, restoreModelSettings } from './services/settings.js'
import './app/theme.css'
import './app/global.css'

ensureKatex()
setupTheme()

void restoreModelSettings().then(() => {
  window.addEventListener('focus', () => void refreshModelKey())
  createRoot(document.getElementById('root') as HTMLElement).render(<App />)
})
