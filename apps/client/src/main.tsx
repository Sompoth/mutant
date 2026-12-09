import { createRoot } from 'react-dom/client'
import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-500.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow-condensed/latin-600.css'
import '@fontsource/barlow-condensed/latin-800-italic.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import { App } from './ui/App'
import './ui/styles.css'
import './ui/presentation.css'
import './ui/lobby.css'
import './ui/polish.css'

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
