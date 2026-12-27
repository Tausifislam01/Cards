/* One online room: seats, turn timing and what each player is allowed to see.
   It knows nothing about HTTP, so another kind of server can reuse it. */
'use strict';
const crypto = require('node:crypto');
const E = require('./engine.js');

const DELAYS = {
  bot: 750,        // a bot's thinking time
  listen: 2000,    // a bot about to lead waits this long for its partner to say "play"
  trick: 1450,     // how long a finished trick stays on the table
  redeal: 2400,
  round: 25000,    // next round starts by itself if someone never presses the button
  turn: 60000,     // after this a bot makes the move for a player
  away: 15000,     // the same, for a player who lost connection
  lobby: 60000,    // a disconnected player loses their seat before the game starts
  idle: 1800000,   // a lobby or finished game nobody touches is closed, but never a game being played
};
const secureRandom = () => crypto.randomInt(2 ** 32) / 2 ** 32;

class RoomError extends Error {}

const cleanName = (name) =>
  [...(typeof name === 'string' ? name : '').replace(/\s+/g, ' ').trim()].slice(0, 12).join('').trim() || 'Player';
// Names that look the same count as the same: ignores capitals and invisible characters.
const nameKey = (name) => name.normalize('NFKC').replace(/\p{Cf}/gu, '').trim().toLowerCase();
const botName = (seat) => `Player ${seat + 1}`;

function cleanOptions(options) {
  const o = options || {};
  return {
    mode: o.mode === 'team' ? 'team' : 'solo',
    rounds: [3, 5, 10].includes(o.rounds) ? o.rounds : 5,
    extraTenths: o.extraTenths === 0 ? 0 : 1,
    mustBeat: o.mustBeat !== false,
    redealWeak: o.redealWeak !== false,
  };
}

// The game as one player may see it, turned so that player sits in seat 0.
function viewFor(game, seat) {
  const turned = (p) => (p - seat + 4) % 4;
  const bySeat = (list) => [0, 1, 2, 3].map((i) => list[(i + seat) % 4]);
  const bySide = (list) => list.map((_, i) => list[(i + seat) % list.length]);
  const trick = (t) => t.map(({ player, card }) => ({ player: turned(player), card }));
  return {
    rules: game.rules, round: game.round, phase: game.phase, trump: game.trump,
    turn: turned(game.turn), dealer: turned(game.dealer),
    hands: bySeat(game.hands).map((hand, i) => (i === 0 ? hand : hand.map(() => null))),
    calls: bySide(game.calls), won: bySide(game.won), totals: bySide(game.totals),
    bids: game.bids && bySeat(game.bids),
    high: game.high && { player: turned(game.high.player), n: game.high.n },
    sideOff: game.sideOff && bySeat(game.sideOff),
    said: game.said && { ...game.said, player: turned(game.said.player) },
    trick: trick(game.trick), tricks: game.tricks.map(trick),
    history: game.history.map((h) => ({ calls: bySide(h.calls), won: bySide(h.won), points: bySide(h.points) })),
  };
}

class Room {
  constructor(code, options, delays = {}) {
    this.code = code;
    this.options = cleanOptions(options);
    this.delays = { ...DELAYS, ...delays };
    this.seats = [null, null, null, null]; // null is a bot
    this.host = null;
    this.game = null;
    this.final = null; // who played the finished game, by seat, and their names then
    this.since = Date.now(); // when the current step began
    this.lastActive = Date.now();
  }

  get playing() { return Boolean(this.game) && this.game.phase !== 'gameEnd'; }
  get humans() { return this.seats.filter(Boolean); }

  join(name) {
    if (this.playing) throw new RoomError('This game has already started.');
    const seat = [0, 2, 1, 3].find((i) => !this.seats[i]);
    if (seat === undefined) throw new RoomError('This room is full.');
    const wanted = cleanName(name);
    const names = [0, 1, 2, 3].map(botName).concat(this.humans.map((p) => p.name)); // bot names are taken too
    if (names.some((n) => nameKey(n) === nameKey(wanted))) {
      throw new RoomError(`Someone in this room is already called ${wanted}. Please edit your name.`);
    }
    const player = {
      name: wanted, token: crypto.randomBytes(16).toString('hex'),
      send: null, links: new Set(), offlineSince: Date.now(), ready: false,
    };
    this.lastActive = Date.now();
    this.seats[seat] = player;
    this.host ??= player;
    this.update();
    return player;
  }

  find(token) {
    const player = this.humans.find((p) => p.token === token);
    if (!player) throw new RoomError('You are no longer in this room.');
    return player;
  }

  // A player can be connected more than once, for example after duplicating the tab.
  // They are away only when the last connection is gone.
  connect(token, send, close = () => {}) {
    const player = this.find(token);
    const link = { send, close };
    player.links.add(link);
    player.send = (state) => { for (const l of player.links) l.send(state); };
    this.update();
    return () => {
      if (!player.links.delete(link) || player.links.size) return;
      player.send = null;
      player.offlineSince = Date.now();
      this.update();
    };
  }

  leave(player) {
    this.seats[this.seats.indexOf(player)] = null;
    const links = [...player.links];
    player.links.clear();
    player.send = null;
    for (const l of links) l.close();
    if (this.host === player) this.host = this.humans.find((p) => p.send) || this.humans[0] || null;
  }

  act(token, action) {
    const player = this.find(token);
    const seat = this.seats.indexOf(player);
    this.lastActive = Date.now();
    switch (action?.type) {
      case 'leave': this.leave(player); break;
      case 'sit':
        if (this.playing) throw new RoomError('You can only change seats before the game.');
        if (![0, 1, 2, 3].includes(action.seat) || this.seats[action.seat]) throw new RoomError('That seat is taken.');
        this.seats[seat] = null;
        this.seats[action.seat] = player;
        break;
      case 'start':
        if (player !== this.host) throw new RoomError('Only the host can start.');
        if (this.playing) throw new RoomError('The game has already started.');
        this.game = E.newGame(this.options, secureRandom);
        this.stepped();
        break;
      case 'say':
        if (!this.game) throw new RoomError('The game has not started.');
        try { E.apply(this.game, seat, action); } catch (err) { throw new RoomError(err.message); }
        break; // the turn clock keeps running
      case 'ready':
        player.ready = true;
        break;
      default:
        if (!this.game) throw new RoomError('The game has not started.');
        try { E.apply(this.game, seat, action); } catch (err) { throw new RoomError(err.message); }
        this.stepped();
    }
    this.update();
  }

  stepped() {
    this.since = Date.now();
    const chance = this.game.phase === 'trickEnd' && E.sayChance(this.game);
    if (chance && !this.seats[chance.player] && E.botSays(this.game, chance.player)) E.sayPlay(this.game, chance.player);
    for (const p of this.humans) p.ready = false;
    if (this.game.phase !== 'gameEnd') return;
    // Seats can change from here on, so keep the result with the people who played.
    this.final = { players: this.seats.slice(), names: this.seatNames() };
    this.lastActive = Date.now();
    for (const p of this.humans) if (!p.send) p.offlineSince = Date.now(); // time to come back and see it
  }

  update() {
    this.schedule();
    this.seats.forEach((p, i) => p?.send?.(this.stateFor(i)));
  }

  // Arrange the next thing that happens without anyone pressing anything.
  schedule() {
    clearTimeout(this.timer);
    if (!this.humans.length) return;
    if (!this.playing) return this.clearLobby();
    const { phase, turn } = this.game;
    const D = this.delays;
    let due;
    let run;
    if (phase === 'trickEnd') [due, run] = [this.since + D.trick, () => E.finishTrick(this.game)];
    else if (phase === 'redeal') [due, run] = [this.since + D.redeal, () => E.redeal(this.game)];
    else if (phase === 'roundEnd') {
      const waiting = this.humans.some((p) => p.send && !p.ready);
      [due, run] = [waiting ? this.since + D.round : 0, () => E.startRound(this.game)];
    } else {
      const p = this.seats[turn];
      const listening = !p && this.seats[(turn + 2) % 4]?.send && E.canSay(this.game, (turn + 2) % 4);
      due = !p ? this.since + (listening ? D.listen : D.bot) : p.send ? this.since + D.turn : Math.max(this.since + D.bot, p.offlineSince + D.away);
      run = () => E.apply(this.game, turn, E.botAction(this.game, turn));
    }
    this.timer = setTimeout(() => { run(); this.stepped(); this.update(); }, Math.max(0, due - Date.now()));
  }

  clearLobby() {
    const gone = this.humans.filter((p) => !p.send).sort((a, b) => a.offlineSince - b.offlineSince)[0];
    const idle = this.lastActive + this.delays.idle;
    const due = gone ? Math.min(idle, gone.offlineSince + this.delays.lobby) : idle;
    this.timer = setTimeout(() => {
      for (const p of due === idle ? this.humans : [gone]) this.leave(p);
      this.update();
    }, Math.max(0, due - Date.now()));
  }

  seatNames() { return this.seats.map((p, i) => (p ? p.name : botName(i))); }

  // The game for the player in this seat. A finished game is shown only to those who played it,
  // from the seat they played in.
  gameFor(seat) {
    if (!this.game) return null;
    const over = !this.playing;
    const from = over ? this.final.players.indexOf(this.seats[seat]) : seat;
    if (from < 0) return null;
    const names = over ? this.final.names : this.seatNames();
    return { ...viewFor(this.game, from), names: names.map((_, i) => names[(i + from) % 4]) };
  }

  stateFor(seat) {
    return {
      code: this.code, you: seat, host: this.seats.indexOf(this.host), options: this.options,
      seats: this.seats.map((p, i) => ({ name: p ? p.name : botName(i), bot: !p, away: Boolean(p) && !p.send })),
      game: this.gameFor(seat),
    };
  }

  close() { clearTimeout(this.timer); }
}

module.exports = { Room, RoomError, DELAYS };
