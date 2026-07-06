import { defineConfig } from 'vite';

export default defineConfig({
  server: {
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
