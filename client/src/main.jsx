// Starts React and draws <App /> inside <div id="root"> from index.html.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// The service worker (public/sw.js) shows the last scorecard when offline. Only in the built
// app: in development it would serve old files while we edit them.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {}); // the app works without it
}
