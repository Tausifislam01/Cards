// Serves the game and its online rooms on a normal computer. Online, worker.mjs does this. No packages needed.
//   node serve.js         this PC only
//   node serve.js --lan   other devices too on the same Wi-Fi
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const dgram = require('node:dgram');
const path = require('node:path');
const crypto = require('node:crypto');
const { Room, RoomError } = require('./room.js');

const PORT = Number(process.env.PORT) || 8000;
const lan = process.argv.includes('--lan');
const MAX_ROOMS = 1000;
const IDLE_ROOM = 15 * 60 * 1000;
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes

// Only these files are ever served.
const FILES = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/engine.js': ['engine.js', 'text/javascript'],
  '/ui.js': ['ui.js', 'text/javascript'],
};

// This PC's address on the real network. Listing the adapters isn't enough, because virtual
// ones (VirtualBox, WSL, VPN) look the same. "Connecting" a UDP socket sends nothing, but
// makes the system pick the adapter it would really use.
let lanAddress = null;
function findLanAddress() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const done = (address) => { socket.close(); resolve(address); };
    socket.on('error', () => done(null));
    socket.connect(53, '8.8.8.8', () => done(socket.address().address));
  });
}

const rooms = new Map();

function createRoom(options) {
  if (rooms.size >= MAX_ROOMS) throw new RoomError('The server is full. Try again later.');
  let code;
  do code = Array.from({ length: 5 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
  while (rooms.has(code));
  const room = new Room(code, options);
  rooms.set(code, room);
  return room;
}

function dropRoom(room) {
  room.close();
  rooms.delete(room.code);
}

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.humans.some((p) => p.send)) room.seen = Date.now();
    else if (!room.humans.length || Date.now() - (room.seen ?? room.lastActive) > IDLE_ROOM) dropRoom(room);
  }
}, 60 * 1000).unref();

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  // Requiring JSON also stops other websites from posting here with a plain form.
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new RoomError('Expected JSON.');
  let text = '';
  req.setEncoding('utf8'); // keeps letters whole when they arrive in two pieces
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 2000) throw new RoomError('Request too large.');
  }
  try { return Object(JSON.parse(text)); } catch { throw new RoomError('Invalid JSON.'); }
}

// Server-sent events: the server pushes a fresh view of the room after every change.
function events(req, res, room, token) {
  room.find(token);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
  });
  const disconnect = room.connect(token, (state) => res.write(`data: ${JSON.stringify(state)}\n\n`), () => res.end());
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  res.on('close', () => { clearInterval(ping); disconnect(); });
}

async function api(req, res, url) {
  const [, , kind, rawCode, verb] = url.pathname.split('/');
  if (kind === 'online' && req.method === 'GET') {
    // Someone playing on this PC needs an address that works on other devices.
    const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');
    return json(res, 200, { local, share: local ? lanAddress : null });
  }
  if (kind !== 'rooms') return json(res, 404, { error: 'Not found' });
  if (!rawCode && req.method === 'POST') {
    const body = await readBody(req);
    const room = createRoom(body.options);
    return json(res, 200, { code: room.code, token: room.join(body.name).token });
  }
  const body = req.method === 'POST' ? await readBody(req) : null; // first, as the room may close meanwhile
  const room = rooms.get(String(rawCode).toUpperCase());
  if (!room) return json(res, 404, { error: 'No room with that code.' });
  if (verb === 'events' && req.method === 'GET') return events(req, res, room, url.searchParams.get('token'));
  if (req.method !== 'POST') return json(res, 405, { error: 'Not allowed' });
  if (verb === 'join') return json(res, 200, { code: room.code, token: room.join(body.name).token });
  if (verb === 'act') {
    room.act(body.token, body.action);
    if (!room.humans.length) dropRoom(room);
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL('http://localhost' + req.url); } catch { return res.writeHead(400).end('Bad request'); }
  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch((err) => {
      if (!(err instanceof RoomError)) console.error(err);
      if (res.headersSent) return res.end();
      json(res, err instanceof RoomError ? 400 : 500, { error: err instanceof RoomError ? err.message : 'Server error' });
    });
    return;
  }
  const file = FILES[url.pathname];
  if (!file) return res.writeHead(404).end('Not found');
  fs.readFile(path.join(__dirname, file[0]), (err, data) => {
    if (err) return res.writeHead(500).end('Could not read file');
    res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${PORT} is busy. Try another: $env:PORT=8080; node serve.js` : err.message);
  process.exit(1);
});

server.listen(PORT, lan ? '0.0.0.0' : '127.0.0.1', async () => {
  console.log(`Call Bridge: http://localhost:${PORT}`);
  if (lan) {
    const address = await findLanAddress();
    if (address) lanAddress = `http://${address}:${PORT}`;
    console.log(lanAddress ? `Other devices: ${lanAddress}` : 'No network found, so other devices cannot connect.');
  }
  console.log('Press Ctrl+C to stop.');
});
