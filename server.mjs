import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.ARISE_PORT || 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('ARISE_PORT must be an integer from 1 to 65535.');
}
const phoneMode = process.argv.includes('--phone');
const phoneHost = process.env.ARISE_HOST;
if (phoneMode && phoneHost && (!net.isIPv4(phoneHost) || phoneHost === '0.0.0.0')) {
  throw new Error("ARISE_HOST must be one of this laptop's own IPv4 addresses, not 0.0.0.0.");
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

async function handle(req, res) {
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
  // Only the files the dashboard loads. Everything else in this folder stays private.
  const isAsset = /^(?:index\.html|bench\.html|styles\.css|js\/[\w-]+\.js)$/.test(name);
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
}

/** This laptop's address on the Control Hub Wi-Fi. Other networks are never opened. */
function hubNetworkAddress() {
  return Object.values(os.networkInterfaces()).flat()
    .find(i => i.family === 'IPv4' && i.address.startsWith('192.168.43.') && i.address !== '192.168.43.1')?.address;
}

/** Follows the laptop on and off the hub Wi-Fi, so start order and reconnects don't matter. */
function servePhones() {
  let current, server, lastMessage;
  const say = message => { if (message !== lastMessage) console.log(message); lastMessage = message; };
  function check() {
    const host = phoneHost || hubNetworkAddress();
    if (host === current) return;
    server?.close();
    server?.closeAllConnections?.();
    server = null;
    current = host;
    if (!host) return say('Phone mode: waiting for the Control Hub Wi-Fi (192.168.43.x). Only this laptop can open the dashboard for now.');
    const next = server = http.createServer(handle);
    next.on('error', error => {
      say('Phone mode: cannot listen on ' + host + ':' + port + ' (' + error.code + '). Retrying.');
      if (server === next) current = null;
    });
    next.listen(port, host, () => say('Phone mode: on a phone on the same Wi-Fi, open\n\n    http://' + host + ':' + port + '/?connect=1\n\n'
      + 'Only one device may take control of the robot. See "Open the dashboard on a phone" in README.md.'));
  }
  check();
  setInterval(check, 2000);
}

const server = http.createServer(handle);
server.on('error', error => {
  console.error('Unable to start Arise:', error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log('Arise Test Platform ready at http://127.0.0.1:' + port + '/');
  console.log('Press Ctrl+C to stop the server.');
  if (phoneMode) servePhones();
});
