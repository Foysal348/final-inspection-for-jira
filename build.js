import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';

for (const name of ['panel', 'admin', 'dashboard']) {
  const out = `static/${name}/build`;
  rmSync(out, { recursive: true, force: true });
  cpSync(`static/${name}/public`, out, { recursive: true });
  cpSync('static/shared/style.css', `${out}/style.css`);
  await build({ entryPoints: [`static/${name}/src/main.js`], bundle: true, minify: true, format: 'iife', target: 'es2022', outfile: `${out}/main.js` });
}
