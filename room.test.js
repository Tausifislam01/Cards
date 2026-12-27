// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room } = require('./room.js');
const E = require('./engine.js');

const FAST = { bot: 0, trick: 0, redeal: 0, round: 20, turn: 40, away: 5 };
const key = (c) => c.s + c.r;

// Every card mentioned anywhere in a message, whatever the field is called.
function cardsIn(value) {
  if (!value || typeof value !== 'object') return [];
  return value.s && value.r ? [key(value)] : Object.values(value).flatMap(cardsIn);
}

// Joins a player who answers every state like a bot would, and checks each state for leaks.
function player(room, name, { plays = true } = {}) {
  const p = room.join(name);
  const me = { token: p.token, states: 0, last: null };
  me.off = room.connect(p.token, (state) => {
    me.states++;
    me.last = state;
    const g = state.game;
    if (!g) return;
    const real = room.game;
    const text = JSON.stringify(state);
    assert.ok(!text.includes('stock') && !text.includes(p.token), 'no undealt cards or tokens');
    assert.deepEqual(g.hands[0].map(key), real.hands[state.you].map(key));
    const allowed = new Set([...g.hands[0], ...[...real.tricks, real.trick].flat().map((t) => t.card)].map(key));
    assert.deepEqual(cardsIn(state).filter((c) => !allowed.has(c)), [], 'only own and already played cards are sent');
    assert.ok(g.hands.slice(1).flat().every((c) => c === null), 'other hands are hidden');
    if (plays) {
      setImmediate(() => {
        if (me.last !== state) return;
        if (g.phase === 'roundEnd') room.act(p.token, { type: 'ready' });
        else if (g.turn === 0 && ['call', 'bid', 'trump', 'play'].includes(g.phase)) {
          room.act(p.token, { type: g.phase, ...E.botAction(real, state.you) });
        }
      });
    }
  });
  return me;
}

const finished = (room) => new Promise((resolve) => {
  const t = setInterval(() => {
    if (room.game?.phase === 'gameEnd') { clearInterval(t); resolve(); }
  }, 5);
});

for (const mode of ['solo', 'team']) {
  test(`${mode}: two people and two bots finish a game without seeing hidden cards`, { timeout: 20000 }, async () => {
    const room = new Room('TEST1', { mode, rounds: 3 }, FAST);
    const a = player(room, 'Ana');
    const b = player(room, 'Ben');
    room.act(a.token, { type: 'start' });
    await finished(room);
    const sides = mode === 'team' ? 2 : 4;
    assert.equal(a.last.game.totals.length, sides);
    const seat = b.last.you;
    assert.deepEqual(b.last.game.totals, a.last.game.totals.map((_, i) => room.game.totals[(i + seat) % sides]));
    assert.equal(room.game.history.length, 3);
    room.close();
  });
}

test('a player who stops responding or disconnects does not block the game', { timeout: 20000 }, async () => {
  const room = new Room('TEST2', { rounds: 3 }, FAST);
  const a = player(room, 'Ana');
  const b = player(room, 'Ben', { plays: false });
  const c = player(room, 'Cy');
  room.act(a.token, { type: 'start' });
  c.off();
  await finished(room);
  assert.ok(b.states > 50);
  assert.equal(a.last.seats[c.last.you].away, true);
  room.close();
});

test('room rules', () => {
  const room = new Room('TEST3', { mode: 'nonsense', rounds: 999 }, FAST);
  assert.equal(room.options.mode, 'solo');
  assert.equal(room.options.rounds, 5);
  const a = room.join('  A   very long name indeed ');
  assert.equal(a.name, 'A very long');
  const b = room.join('');
  assert.equal(b.name, 'Player');
  assert.equal(room.seats.indexOf(b), 2, 'second player sits across');
  assert.throws(() => room.act(b.token, { type: 'start' }), /host/);
  assert.throws(() => room.act('wrong', { type: 'start' }), /no longer/);
  assert.throws(() => room.act(a.token, { type: 'call', n: 3 }), /not started/);
  assert.throws(() => room.act(b.token, { type: 'sit', seat: 0 }), /taken/);
  room.act(b.token, { type: 'sit', seat: 1 });
  assert.equal(room.seats.indexOf(b), 1);
  room.join('C');
  room.join('D');
  assert.throws(() => room.join('E'), /full/);
  room.act(a.token, { type: 'leave' });
  assert.equal(room.host, b);
  room.act(b.token, { type: 'start' });
  assert.throws(() => room.join('E'), /already started/);
  const wrong = room.humans.find((p) => room.seats.indexOf(p) !== room.game.turn);
  assert.throws(() => room.act(wrong.token, { type: 'call', n: 3 }), /Not your call/);
  assert.throws(() => room.act(b.token, { type: 'play' }));
  assert.throws(() => room.act(b.token, null));
  room.close();
});

test('two players cannot use the same name', () => {
  const room = new Room('TEST9', {});
  room.join('Rahim');
  assert.throws(() => room.join(' rahim '), /already called rahim/);
  assert.equal(room.humans.length, 1, 'no seat is used up');
  assert.equal(room.join('Rahim K').name, 'Rahim K');
  room.close();
});

test('names: bot names and look-alikes are refused, odd input is handled', () => {
  const room = new Room('TEST10', null);
  room.join('Ana');
  for (const name of ['Player 3', 'An\u200ba', ' ANA ']) assert.throws(() => room.join(name), /already called/);
  assert.equal(room.join({ toString: 1 }).name, 'Player');
  room.close();
});

test('a player with two tabs open is away only when both are closed', () => {
  const room = new Room('TEST11', {});
  const { token } = room.join('Ana');
  const got = [0, 0];
  const first = room.connect(token, () => { got[0]++; });
  const second = room.connect(token, () => { got[1]++; });
  second();
  assert.equal(room.stateFor(0).seats[0].away, false);
  const before = got[0];
  room.update();
  assert.equal(got[0], before + 1, 'the first tab still gets updates');
  first();
  assert.equal(room.stateFor(0).seats[0].away, true);
  room.close();
});

test('a finished game stays with the people who played it', { timeout: 20000 }, async () => {
  const room = new Room('TEST12', { rounds: 3 }, { ...FAST, lobby: 60000 });
  const a = player(room, 'Ana');
  player(room, 'Ben');
  room.act(a.token, { type: 'start' });
  await finished(room);
  const before = room.stateFor(0).game;
  assert.deepEqual(before.names, ['Ana', 'Player 2', 'Ben', 'Player 4']);
  room.act(a.token, { type: 'sit', seat: 1 });
  const after = room.stateFor(1).game;
  assert.deepEqual([after.names, after.totals], [before.names, before.totals], 'moving seats changes nothing');
  room.join('Cy');
  assert.equal(room.seats[0].name, 'Cy');
  assert.equal(room.stateFor(0).game, null, 'a newcomer sees the lobby');
  room.close();
});

test('someone who dropped out can still come back for the result', { timeout: 20000 }, async () => {
  const room = new Room('TEST13', { rounds: 3 }, { ...FAST, lobby: 150 });
  const a = player(room, 'Ana');
  const b = player(room, 'Ben');
  room.act(a.token, { type: 'start' });
  b.off();
  room.seats[2].offlineSince -= 10000; // gone for much longer than the lobby allows
  await finished(room);
  assert.equal(room.humans.length, 2);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(room.humans.length, 1, 'but the seat is not kept forever');
  room.close();
});

test('an untouched lobby closes, a game being played does not', async () => {
  const lobby = new Room('TEST14', {}, { idle: 40 });
  let closed = 0;
  lobby.connect(lobby.join('Ana').token, () => {}, () => { closed++; });
  const playing = new Room('TEST15', {}, { idle: 40, turn: 60000 });
  const b = playing.join('Ben');
  playing.connect(b.token, () => {}, () => { closed += 10; });
  playing.act(b.token, { type: 'start' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(closed, 1);
  assert.equal(lobby.humans.length, 0);
  assert.equal(playing.humans.length, 1);
  playing.close();
});
