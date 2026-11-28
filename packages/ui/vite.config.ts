import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// L'interface parle à l'API par le même origine : Vite relaie /api et /mcp.
const api = `http://127.0.0.1:${process.env.AUDITR_PORT ?? 4318}`;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: Number(process.env.AUDITR_UI_PORT ?? 5173),
    strictPort: true,
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/mcp': { target: api, changeOrigin: true },
    },
  },
  preview: { host: '127.0.0.1', proxy: { '/api': { target: api, changeOrigin: true } } },
});
