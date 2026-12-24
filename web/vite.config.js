import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1500 },
  server: { proxy: { '/api': 'http://localhost:5680', '/webhook': 'http://localhost:5680', '/oauth': 'http://localhost:5680', '/mcp': 'http://localhost:5680' } },
});
