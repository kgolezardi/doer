import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initializeRendererState } from './hooks';
import './styles.css';

void initializeRendererState().then(() => {
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}).catch((error: unknown) => {
  console.error('Doer could not initialize its renderer state.', error);
});
