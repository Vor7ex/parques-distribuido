import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BoardSandbox } from './components/BoardSandbox';
import './styles/app.css';

const isBoardSandbox =
  new URLSearchParams(window.location.search).get('board') === '1';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('No se encontró el elemento #root para montar la aplicación.');
}

createRoot(rootElement).render(
  <StrictMode>{isBoardSandbox ? <BoardSandbox /> : <App />}</StrictMode>,
);
