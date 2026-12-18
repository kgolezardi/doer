import { build } from 'esbuild';
await build({ entryPoints: ['supabase/functions/doer-api/source.ts'], outfile: 'supabase/functions/doer-api/index.ts', bundle: true, format: 'esm', platform: 'neutral', target: 'es2022' });
