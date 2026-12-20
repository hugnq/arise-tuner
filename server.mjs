import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.ARISE_PORT || 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('ARISE_PORT must be an integer from 1 to 65535.');
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

function send(res, status, body) {
  res.writeHead(status, {'Content-Type': 'text/plain; charset=utf-8'});
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return send(res, 405, 'Method not allowed');
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch {
    return send(res, 400, 'Invalid URL');
  }

  // Serve the standalone root and the Control Hub-style /arise/ path.
  if (pathname === '/arise') {
    res.writeHead(302, {Location: '/arise/'});
    return res.end();
  }
  const route = pathname.startsWith('/arise/') ? pathname.slice(7) : pathname.slice(1);
  const name = route || 'index.html';
  const isAsset = /^(?:index\.html|bench\.html|styles?\.css|(?:map-control|presets|tune)\.js|js\/[\w-]+\.js)$/.test(name);
  if (!isAsset) return send(res, 404, 'Asset not found');

  try {
    const data = await readFile(path.join(root, name));
    res.writeHead(200, {
      'Content-Type': contentTypes[path.extname(name)],
      'Content-Length': data.length,
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    send(res, error.code === 'ENOENT' ? 404 : 500, error.code === 'ENOENT' ? 'Asset not found' : 'Could not read asset');
  }
});

server.on('error', error => {
  console.error('Unable to start Arise:', error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log('Arise Test Platform ready at http://127.0.0.1:' + port + '/');
  console.log('Press Ctrl+C to stop the server.');
});

