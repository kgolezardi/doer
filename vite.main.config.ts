import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    sourcemap: true,
    rollupOptions: { external: ['@powersync/node', '@supabase/supabase-js', 'better-sqlite3'] },
  },
});
