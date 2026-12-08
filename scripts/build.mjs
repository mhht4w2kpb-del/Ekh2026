// Builds static assets: compiled Tailwind CSS, vendored libraries and fonts.
// Nothing is loaded from third-party hosts at runtime.
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const r = p => new URL('../' + p, import.meta.url).pathname;
for (const d of ['public/css', 'public/vendor', 'public/fonts']) mkdirSync(r(d), { recursive: true });

execFileSync(process.execPath, [r('node_modules/tailwindcss/lib/cli.js'), '-c', r('tailwind.config.cjs'), '-i', r('src/app.css'), '-o', r('public/css/app.css'), '--minify'], { stdio: 'inherit' });

const copies = {
  'node_modules/chart.js/dist/chart.umd.js': 'public/vendor/chart.umd.js',
  'node_modules/lucide/dist/umd/lucide.min.js': 'public/vendor/lucide.min.js',
  'node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2': 'public/fonts/plex-arabic-400.woff2',
  'node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-500-normal.woff2': 'public/fonts/plex-arabic-500.woff2',
  'node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-600-normal.woff2': 'public/fonts/plex-arabic-600.woff2',
  'node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-700-normal.woff2': 'public/fonts/plex-arabic-700.woff2',
  'node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2': 'public/fonts/inter-400.woff2',
  'node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2': 'public/fonts/inter-500.woff2',
  'node_modules/@fontsource/inter/files/inter-latin-600-normal.woff2': 'public/fonts/inter-600.woff2',
  'node_modules/@fontsource/inter/files/inter-latin-700-normal.woff2': 'public/fonts/inter-700.woff2',
  'node_modules/@fontsource/reem-kufi/files/reem-kufi-arabic-600-normal.woff2': 'public/fonts/reemkufi-arabic-600.woff2',
  'node_modules/@fontsource/cormorant-garamond/files/cormorant-garamond-latin-500-normal.woff2': 'public/fonts/cormorant-500.woff2',
  'node_modules/@fontsource/cormorant-garamond/files/cormorant-garamond-latin-600-normal.woff2': 'public/fonts/cormorant-600.woff2',
};
for (const [from, to] of Object.entries(copies)) copyFileSync(r(from), r(to));

// Stamp the service worker cache name with a hash of the shell, so a new deploy refreshes it.
const shell = ['public/index.html', 'public/js/app.js', 'public/js/parser.mjs', 'public/js/period.mjs', 'public/js/surplus.mjs', 'public/js/accounts.mjs', 'public/js/rules.mjs', 'public/js/deals.mjs', 'public/js/merchant.mjs', 'public/css/app.css'];
const hash = createHash('sha256');
for (const f of shell) hash.update(readFileSync(r(f)));
const sw = readFileSync(r('src/sw.js'), 'utf8').replace('__VERSION__', hash.digest('hex').slice(0, 12));
writeFileSync(r('public/sw.js'), sw);
// Which version this copy runs and which GitHub repository it was built from (Netlify sets
// REPOSITORY_URL on its builds), so the app can tell its owner when the template has something newer.
const version = existsSync(r('VERSION')) ? readFileSync(r('VERSION'), 'utf8').trim() : '';
writeFileSync(r('public/build-info.json'), JSON.stringify({ version, repo: process.env.REPOSITORY_URL || '' }));
console.log('build: assets ready', version || '');
