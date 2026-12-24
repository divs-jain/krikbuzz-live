// Vite settings. In development, Vite serves React on port 5173 and forwards
// /api and /ws to our Node server on port 3000, so the browser sees one address.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/ws': { target: 'ws://localhost:3000', ws: true },
    },
  },
});
