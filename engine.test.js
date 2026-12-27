// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./engine.js');

const cards = (str) => str.split(' ').filter(Boolean).map((t) => ({
  s: t[0], r: { A: 14, K: 13, Q: 12, J: 11, T: 10 }[t[1]] || Number(t[1]),
}));
const trick = (str) => cards(str).map((card, player) => ({ player, card }));
const show = (list) => list.map((c) => c.s + c.r).join(' ');
const legal = (hand, t, mustBeat = true) => show(E.legalCards(cards(hand), trick(t), { mustBeat }));

function rngFrom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('trick winner', () => {
  assert.equal(E.winningPlay(trick('H9 HK DA H2')).player, 1);
  assert.equal(E.winningPlay(trick('HA S2 S5 HK')).player, 2);
});

test('legal cards with must-beat', () => {
  assert.equal(legal('H3 HQ SA', 'H9'), 'H12');
  assert.equal(legal('H3 H5 SA', 'H9'), 'H3 H5');
  assert.equal(legal('H3 HQ SA', 'H9 S2'), 'H3 H12', 'already trumped: any card of the led suit');
  assert.equal(legal('D3 S4 S9', 'H9'), 'S4 S9', 'void: must trump');
  assert.equal(legal('D3 S4 S9', 'H9 S7'), 'S9', 'void: must overtrump');
  assert.equal(legal('D3 S4', 'H9 S7'), 'D3 S4', 'cannot overtrump: anything');
  assert.equal(legal('D3 C4', 'H9'), 'D3 C4');
});

test('legal cards without must-beat', () => {
  assert.equal(legal('H3 HQ SA', 'H9', false), 'H3 H12');
  assert.equal(legal('D3 S4', 'H9', false), 'D3 S4');
});

test('scoring in tenths', () => {
  assert.equal(E.scoreRound(4, 6, { extraTenths: 1 }), 42);
  assert.equal(E.scoreRound(4, 6, { extraTenths: 0 }), 40);
  assert.equal(E.scoreRound(4, 3, { extraTenths: 1 }), -40);
});

for (const mustBeat of [true, false]) {
  test(`2000 bot games stay consistent (mustBeat=${mustBeat})`, (t) => {
    const rng = rngFrom(7);
    let made = 0, hands = 0, callSum = 0;
    for (let i = 0; i < 2000; i++) {
      const g = E.newGame({ mustBeat }, rng);
      for (;;) {
        assert.equal(new Set(g.hands.flat().map((c) => c.s + c.r)).size, 52);
        assert.ok(!g.hands.some((h) => E.isWeak(h)));
        while (g.phase === 'call') E.placeCall(g, g.turn, E.botCall(g.hands[g.turn]));
        while (g.phase === 'play' || g.phase === 'trickEnd') {
          if (g.phase === 'trickEnd') E.finishTrick(g);
          else E.playCard(g, g.turn, E.botCard(g, g.turn));
        }
        assert.equal(g.won.reduce((a, b) => a + b), 13);
        g.calls.forEach((c, p) => { hands++; callSum += c; if (g.won[p] >= c) made++; });
        if (g.phase === 'gameEnd') break;
        E.startRound(g);
      }
      assert.equal(g.history.length, 5);
      g.totals.forEach((v, p) => assert.equal(v, g.history.reduce((a, h) => a + h.points[p], 0)));
    }
    t.diagnostic(`calls made ${(100 * made / hands).toFixed(1)}%, average call ${(callSum / hands).toFixed(2)}`);
  });
}

/* ---------- Team mode ---------- */

const teamGame = (seed = 1) => E.newGame({ mode: 'team' }, rngFrom(seed));
const next = (g) => (g.dealer + 1) % 4;

test('team calling: 6 cards, minimum 7, last player must call', () => {
  const g = teamGame();
  assert.deepEqual(g.hands.map((h) => h.length), [6, 6, 6, 6]);
  assert.throws(() => E.placeBid(g, g.turn, 6));
  for (let i = 0; i < 3; i++) E.placeBid(g, g.turn, 0);
  assert.equal(g.turn, g.dealer);
  assert.throws(() => E.placeBid(g, g.turn, 0), /must call/);
  E.placeBid(g, g.turn, 7);
  assert.equal(g.phase, 'trump');
  assert.equal(g.turn, g.dealer);
});

test('team calling: only a higher call takes over, other team gets 3', () => {
  const g = teamGame(3);
  const first = next(g);
  E.placeBid(g, g.turn, 7);
  assert.throws(() => E.placeBid(g, g.turn, 7));
  E.placeBid(g, g.turn, 8);
  E.placeBid(g, g.turn, 0);
  E.placeBid(g, g.turn, 0);
  const caller = (first + 1) % 4;
  assert.equal(g.turn, caller);
  assert.throws(() => E.chooseTrump(g, first, 'H'));
  E.chooseTrump(g, caller, 'H');
  assert.equal(g.calls[caller % 2], 8);
  assert.equal(g.calls[1 - (caller % 2)], 3);
  assert.deepEqual(g.hands.map((h) => h.length), [13, 13, 13, 13]);
  assert.equal(g.turn, first, 'player after the dealer leads');
});

test('team play: no need to beat your partner', () => {
  const rules = { mode: 'team', mustBeat: true };
  const t = [{ player: 0, card: cards('HK')[0] }, { player: 1, card: cards('H2')[0] }];
  const go = (hand, player, tr = t) => show(E.legalCards(cards(hand), tr, rules, 'C', player));
  assert.equal(go('H3 HA C5', 2), 'H3 H14', 'partner winning: any card of the suit');
  assert.equal(go('D3 C5', 2), 'D3 C5', 'partner winning, void: any card');
  const lead = [t[0]];
  assert.equal(go('H3 HA C5', 1, lead), 'H14', 'opponent winning: must beat');
  assert.equal(go('D3 C5 SA', 1, lead), 'C5', 'opponent winning, void: must trump');
});

test('team play: "must play higher" can be turned off', () => {
  const g = E.newGame({ mode: 'team', mustBeat: false }, rngFrom(1));
  assert.equal(g.rules.mustBeat, false);
  assert.equal(teamGame().rules.mustBeat, true, 'on by default');
  const go = (hand) => show(E.legalCards(cards(hand), trick('D4'), g.rules, 'C', 1));
  assert.equal(go('D3 D5 SA'), 'D3 D5', 'either diamond, but still follow suit');
  assert.equal(go('H3 C5'), 'H3 C5', 'void: no need to trump');
});

test('weak hands: no trump or no J Q K A', () => {
  assert.ok(E.isWeak(cards('H2 H3 SA'), 'C'));
  assert.ok(E.isWeak(cards('C2 H3 S9'), 'C'));
  assert.ok(!E.isWeak(cards('C2 H3 SJ'), 'C'));
});

for (const mustBeat of [true, false]) test(`2000 team games stay consistent (mustBeat=${mustBeat})`, (t) => {
  const rng = rngFrom(11);
  const seen = { redeal: 0, rounds: 0, forced: 0, made: 0, defended: 0, over7: 0 };
  for (let i = 0; i < 2000; i++) {
    const g = E.newGame({ mode: 'team', mustBeat }, rng);
    for (;;) {
      while (g.phase === 'bid') E.placeBid(g, g.turn, E.botBid(g, g.turn));
      if (g.bids.filter((b) => b === 0).length === 3 && g.high.player === g.dealer) seen.forced++;
      const caller = g.turn;
      E.chooseTrump(g, caller, E.botTrump(g.hands[caller]));
      if (g.phase === 'redeal') {
        const before = [g.round, g.dealer];
        E.redeal(g);
        assert.deepEqual([g.round, g.dealer, g.phase], [...before, 'bid']);
        seen.redeal++;
        continue;
      }
      assert.equal(new Set(g.hands.flat().map((c) => c.s + c.r)).size, 52);
      while (g.phase === 'play' || g.phase === 'trickEnd') {
        if (g.phase === 'trickEnd') E.finishTrick(g);
        else E.playCard(g, g.turn, E.botCard(g, g.turn));
      }
      const h = g.history.at(-1);
      assert.equal(h.won[0] + h.won[1], 13);
      h.points.forEach((v, s) => assert.equal(v, (h.won[s] >= h.calls[s] ? 10 : -10) * h.calls[s]));
      const side = caller % 2;
      seen.rounds++;
      if (h.calls[side] > 7) seen.over7++;
      if (h.won[side] >= h.calls[side]) seen.made++;
      if (h.won[1 - side] >= 3) seen.defended++;
      if (g.phase === 'gameEnd') break;
      E.startRound(g);
    }
  }
  const pct = (n) => (100 * n / seen.rounds).toFixed(1) + '%';
  t.diagnostic(`callers made it ${pct(seen.made)}, others got 3 ${pct(seen.defended)}, forced calls ${pct(seen.forced)}, above 7 ${pct(seen.over7)}, redeals ${pct(seen.redeal)}`);
});

test('known off suits: announced at the deal or by not following', () => {
  const off = E.knownOff({ tricks: [trick('H9 HK DA H2')], trick: trick('S4 C2') });
  assert.deepEqual(off.map((s) => [...s].join('')), ['', 'S', 'H', '']);
});

test('say "play": only the winner\'s partner, once, for the suit that was led', () => {
  const g = teamGame(5);
  g.phase = 'trickEnd';
  g.trump = 'C';
  g.trick = trick('H9 HA H2 H3'); // player 1 wins, so player 3 may speak
  for (const p of [0, 1, 2]) assert.throws(() => E.sayPlay(g, p));
  assert.equal(E.saidNow(g), null);
  E.sayPlay(g, 3);
  assert.throws(() => E.sayPlay(g, 3));
  E.finishTrick(g);
  assert.deepEqual(E.saidNow(g), { player: 3, suit: 'H', trick: 1 });
  g.hands[1] = cards('SA H4 H8 DK');
  assert.equal(show([E.botCard(g, 1)]), 'H4', 'a bot does what its partner asks');
  g.hands[1] = cards('SA DK');
  E.botCard(g, 1); // cannot follow the request, must still find a card
  g.tricks.push(trick('S2 S3 S4 S5'), []);
  assert.equal(E.saidNow(g), null, 'forgotten after that trick');
});

test('side off is announced at 13 cards, never for trump, and never changes during play', () => {
  const rng = rngFrom(21);
  let found = 0;
  for (const mode of ['solo', 'team']) {
    for (let i = 0; i < 300; i++) {
      const g = E.newGame({ mode }, rng);
      if (mode === 'team') {
        assert.equal(g.sideOff, null, 'nothing announced on 6 cards');
        while (g.phase === 'bid') E.apply(g, g.turn, E.botAction(g, g.turn));
        assert.equal(g.sideOff, null);
        E.apply(g, g.turn, E.botAction(g, g.turn));
        if (g.phase === 'redeal') { assert.equal(g.sideOff, null, 'cancelled hands stay secret'); continue; }
      }
      const want = g.hands.map((h) => E.SUITS.filter((s) => s !== g.trump && !h.some((c) => c.s === s)));
      assert.deepEqual(g.sideOff, want);
      found += want.flat().length;
      while (g.tricks.length < 8) {
        if (g.phase === 'trickEnd') E.finishTrick(g);
        else E.apply(g, g.turn, E.botAction(g, g.turn));
      }
      assert.deepEqual(g.sideOff, want);
    }
  }
  assert.ok(found > 20);
});

test('cards are never dealt again in the middle of a round', () => {
  for (const mode of ['solo', 'team']) {
    const g = E.newGame({ mode }, rngFrom(4));
    const before = JSON.stringify(g.hands);
    assert.throws(() => E.startRound(g), /not finished/);
    assert.equal(JSON.stringify(g.hands), before);
  }
});
