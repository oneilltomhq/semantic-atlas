import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    // Distinctive port (away from the default 5173) so it never collides with
    // other Vite projects. strictPort makes Vite fail loudly if it's taken,
    // instead of silently bumping to the next free port.
    port: 5280,
    strictPort: true,
    fs: {
      strict: false
    }
  },
  publicDir: 'public',
  resolve: {
    preserveSymlinks: false,
    // lib3 is consumed as a linked file: dependency with its own node_modules;
    // dedupe keeps a single three instance (NodeMaterial etc. must match).
    dedupe: ['three']
  },
  optimizeDeps: {
    exclude: ['@oneilltom/lib3']
  }
});
