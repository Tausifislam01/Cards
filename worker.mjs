/* The room server for Cloudflare. serve.js does the same job on a normal computer.
   Each room is one Durable Object, so everyone in a room talks to the same copy.
   Cloudflare serves the game's own files itself (see wrangler.jsonc and .assetsignore). */
import { DurableObject } from 'cloudflare:workers';
import { Room, RoomError } from './room.js';

const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes
const CODE = new RegExp(`^[${CODE_LETTERS}]{5}$`);

const GONE = 4000;     // tells the page to stop reconnecting; ui.js knows this number too
const SILENT = 150000; // browsers say hello every 25 s, or once a minute from a background tab

const json = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const notFound = () => json(404, { error: 'No room with that code.' });

function newCode() {
  let code = '';
  while (code.length < 5) {
    const n = crypto.getRandomValues(new Uint8Array(1))[0];
    if (n < 248) code += CODE_LETTERS[n % 31]; // 248 = 8 x 31, so every letter is equally likely
  }
  return code;
}

async function readBody(request) {
  // Requiring JSON also stops other websites from posting here with a plain form.
  if (!/^application\/json/.test(request.headers.get('Content-Type') || '')) throw new RoomError('Expected JSON.');
  const text = await request.text();
  if (text.length > 2000) throw new RoomError('Request too large.');
  try { return Object(JSON.parse(text)); } catch { throw new RoomError('Invalid JSON.'); }
}

export class GameRoom extends DurableObject {
  room = null; // kept in memory only, so a new deployment ends games in progress

  async fetch(request) {
    try {
      return await this.answer(request);
    } catch (err) {
      if (err instanceof RoomError) return json(400, { error: err.message });
      console.error(err);
      return json(500, { error: 'Server error' });
    }
  }

  async answer(request) {
    const url = new URL(request.url);
    const [, , , code, verb] = url.pathname.split('/');
    const body = request.method === 'POST' ? await readBody(request) : null;
    if (this.room && !this.room.humans.length) this.close();
    if (verb === 'create') {
      if (this.room) return json(409, { error: 'That code is taken.' });
      this.room = new Room(code, body.options);
      return json(200, { code, token: this.room.join(body.name).token, socket: true });
    }
    if (verb === 'events' && !body) return this.events(url.searchParams.get('token'));
    if (!this.room) return notFound();
    if (verb === 'join' && body) return json(200, { code, token: this.room.join(body.name).token, socket: true });
    if (verb === 'act' && body) {
      this.room.act(body.token, body.action);
      if (!this.room.humans.length) this.close();
      return json(200, { ok: true });
    }
    return json(404, { error: 'Not found' });
  }

  close() {
    this.room.close();
    this.room = null;
  }

  // The server pushes a fresh view of the room after every change. serve.js uses server-sent
  // events for this, but on Cloudflare those don't report when a player's browser goes away.
  events(token) {
    const { 0: client, 1: socket } = new WebSocketPair();
    socket.accept();
    const { room } = this;
    if (!room || !room.humans.some((p) => p.token === token)) {
      socket.close(GONE, 'Not in this room');
      return new Response(null, { status: 101, webSocket: client });
    }
    let heard = Date.now();
    let disconnect = () => {};
    const check = setInterval(() => { if (Date.now() - heard > SILENT) stop(); }, 15000);
    const stop = () => {
      clearInterval(check);
      disconnect();
      try { socket.close(1000); } catch { /* already closed */ }
    };
    socket.addEventListener('message', () => { heard = Date.now(); });
    socket.addEventListener('close', stop);
    socket.addEventListener('error', stop);
    disconnect = room.connect(token, (state) => {
      try { socket.send(JSON.stringify(state)); } catch { /* closing, 'close' follows */ }
    }, () => {
      clearInterval(check);
      try { socket.close(GONE, 'Not in this room'); } catch { /* already closed */ }
    });
    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, api, kind, rawCode, verb] = url.pathname.split('/');
    if (api !== 'api') return new Response('Not found', { status: 404 });
    if (kind === 'online' && request.method === 'GET') return json(200, { local: false, share: null });
    if (kind !== 'rooms') return json(404, { error: 'Not found' });

    if (Number(request.headers.get('Content-Length')) > 10000) return json(400, { error: 'Request too large.' });
    const ask = (code, path, req) => {
      url.pathname = `/api/rooms/${code}/${path}`;
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(new Request(url, req));
    };
    if (!rawCode) {
      if (request.method !== 'POST') return json(405, { error: 'Not allowed' });
      const copy = { method: 'POST', headers: { 'Content-Type': request.headers.get('Content-Type') || '' }, body: await request.text() };
      for (let tries = 0; tries < 5; tries++) {
        const res = await ask(newCode(), 'create', copy);
        if (res.status !== 409) return res;
      }
      return json(503, { error: 'The server is full. Try again later.' });
    }
    const code = rawCode.toUpperCase();
    if (!CODE.test(code)) return notFound();
    if (!['join', 'act', 'events'].includes(verb)) return json(404, { error: 'Not found' });
    if (request.method !== (verb === 'events' ? 'GET' : 'POST')) return json(405, { error: 'Not allowed' });
    if (verb === 'events' && request.headers.get('Upgrade') !== 'websocket') return json(426, { error: 'Expected a WebSocket.' });
    return ask(code, verb, request);
  },
};
