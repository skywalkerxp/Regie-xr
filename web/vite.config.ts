import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En développement, l'interface (port 5173) parle au serveur de régie (port 8080).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8080', ws: true },
    },
  },
});
