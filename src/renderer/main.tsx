import { createRoot } from 'react-dom/client';
import App from './App';
import EditorApp from './EditorApp';
import './styles.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element.');
}

const query = new URLSearchParams(window.location.search);
const labKeys = ['benchmark', 'capacity', 'samples', 'interaction', 'still', 'scene', 'uncapped'];
const isLabMode = labKeys.some((key) => query.has(key));
document.title = isLabMode ? 'SVG3DER — Magic Circle Lab' : 'SVG3DER — Magic Circle Editor';

createRoot(root).render(isLabMode ? <App /> : <EditorApp />);
