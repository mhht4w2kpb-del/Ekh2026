// Local test server: serves public/ and runs the real functions against an in-memory Postgres.
// Usage: node scripts/dev-server.mjs [port]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { NetlifyDB } from '@netlify/database-dev';

const root = new URL('../public/', import.meta.url).pathname;
const pg = new NetlifyDB();
process.env.NETLIFY_DB_URL = await pg.start();
await pg.applyMigrations(new URL('../netlify/database/migrations', import.meta.url).pathname);
const fn = async name => (await import(`../netlify/functions/${name}.mts`)).default;
const routes = { setup: await fn('setup'), sync: await fn('sync'), inbox: await fn('inbox'), assistant: await fn('assistant'), siri: await fn('siri'), advisor: await fn('advisor'), merchants: await fn('merchants') };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const sm = url.pathname.match(/^\/api\/siri\/([\w-]+)\/(summary|budgets)$/);
    const m = sm ? ['', 'siri', sm[1], sm[2]] : url.pathname.match(/^\/api\/(setup|sync|assistant|inbox|advisor|merchants)(?:\/([\w-]+))?$/);
    if (m) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
      const out = await routes[m[1]](request, { params: m[2] ? { token: m[2], ...(m[3] ? { action: m[3] } : {}) } : {} });
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
      return;
    }
    let p = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!p.startsWith(root)) { res.writeHead(403).end(); return; }
    if ((await stat(p).catch(() => null))?.isDirectory()) p = join(p, 'index.html');
    const data = await readFile(p);
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 500).end(String(e.message || e));
  }
}).listen(Number(process.argv[2] || 8888), () => console.log('dev server ready'));
