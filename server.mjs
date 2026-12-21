import {createServer} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {readFile, stat} from 'node:fs/promises';
import {extname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png':'image/png', '.jpg':'image/jpeg', '.svg': 'image/svg+xml',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

export function serve(port = 8787, host = '127.0.0.1', tls) {
  const server = tls ? createSecureServer(tls) : createServer();
  server.on('request', async (req,res) => {
    try {
      if (!['GET','HEAD'].includes(req.method)) {res.writeHead(405).end(); return;}
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const filename = resolve(root, '.' + (path === '/' ? '/index.html' : path));
      if (!filename.startsWith(resolve(root) + sep)) {res.writeHead(403).end(); return;}
      const info = await stat(filename);
      if (!info.isFile()) {res.writeHead(404).end(); return;}
      const etag = '"' + info.size + '-' + Math.floor(info.mtimeMs) + '"';
      if (req.headers['if-none-match'] === etag) {res.writeHead(304).end(); return;}
      const content = req.method === 'GET' ? await readFile(filename) : null;
      res.writeHead(200, {
        'Content-Type': types[extname(filename)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': info.size,
        'Cache-Control': 'no-cache',
        ETag: etag,
      }).end(content);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  return server.listen(port, host);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  serve(port)
    .on('error', e => {console.error(e.code === 'EADDRINUSE' ? '端口已在使用，请检查已有的本机服务。' : e.message);process.exitCode=1;})
    .on('listening', () => console.log('星野   http://127.0.0.1:' + port + '\n按 Ctrl+C 停止。'));
}
