import { createRoot } from 'react-dom/client'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import { Dashboard } from './Dashboard'
import './admin.css'

const root = document.getElementById('root')
if (root) createRoot(root).render(<Dashboard />)
