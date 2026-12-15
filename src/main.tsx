import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { ensureKatex } from './services/markdown/katex.js'
import { invalidateNvidiaRoute } from './services/api/nvidiaRoute.js'
import { refreshModelKey, restoreModelSettings } from './services/settings.js'
import { initLogReporter } from './services/logReporter.js'
import { readCurrentBundleVersion } from './services/appUpdate.js'
import './app/theme.css'
import './app/global.css'

ensureKatex()
setupTheme()
initLogReporter({ version: readCurrentBundleVersion() })

const networkChanged = () => invalidateNvidiaRoute()
window.addEventListener('online', networkChanged)
window.addEventListener('offline', networkChanged)

void restoreModelSettings().then(() => {
  window.addEventListener('focus', () => void refreshModelKey())
  createRoot(document.getElementById('root') as HTMLElement).render(<App />)
})
