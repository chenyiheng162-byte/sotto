import '@fontsource-variable/schibsted-grotesk';
import '@fontsource-variable/spline-sans-mono';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
