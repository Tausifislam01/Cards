/* Call Bridge rules and bot players. No DOM access, so it also runs in Node. */
(function (root) {
  'use strict';

  const SUITS = ['S', 'H', 'C', 'D'];
  const TRUMP = 'S'; // fixed in solo; in team mode the caller chooses
  const TEAM = { minCall: 7, otherCall: 3, firstDeal: 6 };
  const DEFAULT_RULES = {
    mode: 'solo',        // 'solo' or 'team' (see TEAM_RULES.md)
    rounds: 5,
    mustBeat: true,      // must beat the winning card (and trump when void) if able
    extraTenths: 1,      // tenths of a point per trick over the call (0 = none)
    redealWeak: true,    // redeal if any hand has no spade or no J/Q/K/A
  };

  // Card: { s: suit, r: 2..14 }. Scores are stored in tenths to avoid float drift.
  function makeDeck() {
    const deck = [];
    for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push({ s, r });
    return deck;
  }

  function shuffle(deck, rng) {
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  // Trump first; the rotation keeps red and black suits alternating.
  function sortHand(hand, trump = TRUMP) {
    const order = (c) => (SUITS.indexOf(c.s) - SUITS.indexOf(trump) + 4) % 4;
    return hand.sort((a, b) => order(a) - order(b) || b.r - a.r);
  }

  const isWeak = (hand, trump = TRUMP) =>
    !hand.some((c) => c.s === trump) || !hand.some((c) => c.r >= 11);

  // calls, won and totals are kept per side: a player in solo, a team in team mode.
  const sideOf = (game, player) => (game.rules.mode === 'team' ? player % 2 : player);

  function deal(rules, rng) {
    for (;;) {
      const deck = shuffle(makeDeck(), rng);
      const hands = [0, 1, 2, 3].map((p) => sortHand(deck.slice(p * 13, p * 13 + 13)));
      if (!rules.redealWeak || !hands.some((hand) => isWeak(hand))) return hands;
    }
  }

  // Does a beat b, where b is currently winning?
  function beats(a, b, trump = TRUMP) {
    if (a.s === b.s) return a.r > b.r;
    return a.s === trump;
  }

  function winningPlay(trick, trump = TRUMP) {
    return trick.reduce((best, play) => (beats(play.card, best.card, trump) ? play : best));
  }

  // player matters only in team mode, where you need not beat your own partner.
  function legalCards(hand, trick, rules, trump = TRUMP, player = null) {
    if (!trick.length) return hand.slice();
    const led = trick[0].card.s;
    const winning = winningPlay(trick, trump);
    const best = winning.card;
    const partnerWins = rules.mode === 'team' && player !== null && (winning.player + 2) % 4 === player;
    const mustBeat = rules.mustBeat && !partnerWins;
    const follow = hand.filter((c) => c.s === led);
    if (follow.length) {
      const higher = follow.filter((c) => beats(c, best, trump));
      return mustBeat && higher.length ? higher : follow;
    }
    if (mustBeat) {
      const trumps = hand.filter((c) => c.s === trump && beats(c, best, trump));
      if (trumps.length) return trumps;
    }
    return hand.slice();
  }

  const legalFor = (game, player) =>
    legalCards(game.hands[player], game.trick, game.rules, game.trump, player);

  // Side suits each player was dealt none of. Announced to everyone once all 13 cards are out.
  const dealtOff = (hands, trump) =>
    hands.map((hand) => SUITS.filter((s) => s !== trump && !hand.some((c) => c.s === s)));

  // Suits each player is known to be out of: announced at the deal, or by not following since.
  function knownOff(game) {
    const off = [0, 1, 2, 3].map((p) => new Set(game.sideOff && game.sideOff[p]));
    for (const t of game.tricks.concat([game.trick])) {
      for (const { player, card } of t) if (card.s !== t[0].card.s) off[player].add(t[0].card.s);
    }
    return off;
  }

  /* Team mode: when your partner wins a trick you may say "play", asking them to lead
     the same suit again. It is only a request, and everyone hears it. */
  function sayChance(game) {
    if (game.rules.mode !== 'team') return null;
    const ended = game.phase === 'trickEnd';
    const last = ended ? game.trick : game.tricks[game.tricks.length - 1];
    if (!last || !(ended || (game.phase === 'play' && !game.trick.length))) return null;
    const trick = game.tricks.length + (ended ? 1 : 0); // the trick being asked about
    if (trick >= 13) return null;
    const leader = winningPlay(last, game.trump).player;
    return { player: (leader + 2) % 4, suit: last[0].card.s, trick };
  }

  // What has been said about the coming or current trick, if anything.
  const saidNow = (game) => (game.said && game.said.trick >= game.tricks.length ? game.said : null);

  function canSay(game, player) {
    const chance = sayChance(game);
    return Boolean(chance) && chance.player === player && !(game.said && game.said.trick === chance.trick);
  }

  function sayPlay(game, player) {
    if (!canSay(game, player)) throw new Error('You cannot say that now');
    game.said = sayChance(game);
  }

  function scoreRound(call, won, rules) {
    return won < call ? -call * 10 : call * 10 + (won - call) * rules.extraTenths;
  }

  function newGame(rules, rng) {
    const game = {
      rules: Object.assign({}, DEFAULT_RULES, rules),
      rng: rng || Math.random,
      round: 0,
      dealer: 0,
      totals: [],
      history: [],
    };
    if (game.rules.mode === 'team') game.rules.extraTenths = 0;
    game.totals = game.rules.mode === 'team' ? [0, 0] : [0, 0, 0, 0];
    game.dealer = Math.floor(game.rng() * 4);
    startRound(game);
    return game;
  }

  function startRound(game) {
    if (game.round > 0 && game.phase !== 'roundEnd') throw new Error('Round not finished'); // never reshuffle midway
    if (game.round > 0) game.dealer = (game.dealer + 1) % 4;
    game.round++;
    dealRound(game);
  }

  function dealRound(game) {
    const team = game.rules.mode === 'team';
    game.said = null;
    game.sideOff = null;
    game.calls = game.totals.map(() => null);
    game.won = game.totals.map(() => 0);
    game.trick = [];
    game.tricks = [];
    game.turn = (game.dealer + 1) % 4;
    if (team) {
      const deck = shuffle(makeDeck(), game.rng);
      const n = TEAM.firstDeal;
      game.trump = null;
      game.hands = [0, 1, 2, 3].map((p) => sortHand(deck.slice(p * n, p * n + n)));
      game.stock = deck.slice(4 * n);
      game.bids = [null, null, null, null]; // 0 means pass
      game.high = null;
      game.phase = 'bid';
    } else {
      game.trump = TRUMP;
      game.hands = deal(game.rules, game.rng);
      game.sideOff = dealtOff(game.hands, TRUMP);
      game.phase = 'call';
    }
  }

  /* ---------- Team mode: bid, choose trump, then the rest of the cards ---------- */

  const minBid = (game) => (game.high ? game.high.n + 1 : TEAM.minCall);
  const canPass = (game) => Boolean(game.high) || game.turn !== game.dealer;

  function placeBid(game, player, n) {
    if (game.phase !== 'bid' || game.turn !== player) throw new Error('Not your call');
    if (n === 0) {
      if (!canPass(game)) throw new Error('The last player must call');
    } else {
      if (!Number.isInteger(n) || n < minBid(game) || n > 13) throw new Error('Invalid call');
      game.high = { player, n };
    }
    game.bids[player] = n;
    if (player === game.dealer) {
      game.phase = 'trump';
      game.turn = game.high.player;
    } else game.turn = (player + 1) % 4;
  }

  // Leaves the game in 'play', or in 'redeal' if a hand is weak; then call redeal.
  function chooseTrump(game, player, suit) {
    if (game.phase !== 'trump' || game.turn !== player) throw new Error('Not your choice');
    if (!SUITS.includes(suit)) throw new Error('Unknown suit');
    game.trump = suit;
    game.hands = game.hands.map((hand, p) => sortHand(hand.concat(game.stock.slice(p * 7, p * 7 + 7)), suit));
    game.stock = [];
    game.calls = [TEAM.otherCall, TEAM.otherCall];
    game.calls[sideOf(game, player)] = game.high.n;
    game.turn = (game.dealer + 1) % 4;
    game.phase = game.hands.some((hand) => isWeak(hand, suit)) ? 'redeal' : 'play';
    if (game.phase === 'play') game.sideOff = dealtOff(game.hands, suit);
  }

  function redeal(game) {
    if (game.phase !== 'redeal') throw new Error('No redeal needed');
    dealRound(game);
  }

  function placeCall(game, player, n) {
    if (game.phase !== 'call' || game.turn !== player) throw new Error('Not your call');
    if (!Number.isInteger(n) || n < 1 || n > 13) throw new Error('Call must be 1 to 13');
    game.calls[player] = n;
    game.turn = (player + 1) % 4;
    if (game.calls.every((c) => c !== null)) game.phase = 'play';
  }

  // The fourth card moves the game to 'trickEnd'; call finishTrick to continue.
  function playCard(game, player, card) {
    if (game.phase !== 'play' || game.turn !== player) throw new Error('Not your turn');
    const legal = legalFor(game, player);
    const chosen = legal.find((c) => c.s === card.s && c.r === card.r);
    if (!chosen) throw new Error('Illegal card');
    game.hands[player] = game.hands[player].filter((c) => c !== chosen);
    game.trick.push({ player, card: chosen });
    if (game.trick.length === 4) game.phase = 'trickEnd';
    else game.turn = (player + 1) % 4;
  }

  function finishTrick(game) {
    if (game.phase !== 'trickEnd') throw new Error('Trick not complete');
    const winner = winningPlay(game.trick, game.trump).player;
    game.won[sideOf(game, winner)]++;
    game.tricks.push(game.trick);
    game.trick = [];
    game.turn = winner;
    game.phase = 'play';
    if (game.tricks.length === 13) {
      const points = game.calls.map((c, p) => scoreRound(c, game.won[p], game.rules));
      points.forEach((v, p) => { game.totals[p] += v; });
      game.history.push({ calls: game.calls.slice(), won: game.won.slice(), points });
      game.phase = game.round >= game.rules.rounds ? 'gameEnd' : 'roundEnd';
    }
    return winner;
  }

  /* ---------- Bots: they use only their own hand and cards already played ---------- */

  function estimateTricks(hand) {
    const by = {};
    for (const s of SUITS) by[s] = hand.filter((c) => c.s === s);
    const has = (s, r) => by[s].some((c) => c.r === r);
    const trumps = by[TRUMP].length;
    let total = 0;
    let highTrumps = 0;

    if (has('S', 14)) { total += 1; highTrumps++; }
    if (has('S', 13) && trumps >= 2) { total += 0.9; highTrumps++; }
    if (has('S', 12) && trumps >= 3) { total += 0.7; highTrumps++; }
    const longTrumps = Math.max(0, trumps - Math.max(3, highTrumps));
    total += longTrumps * 0.85;

    let ruffs = 0;
    for (const s of ['H', 'C', 'D']) {
      const n = by[s].length;
      if (has(s, 14)) total += n <= 5 ? 0.9 : 0.6;
      if (has(s, 13)) total += n === 1 ? 0.25 : n <= 4 ? 0.7 : 0.4;
      if (has(s, 12)) total += n >= 3 && n <= 4 ? 0.3 : 0.05;
      ruffs += n === 0 ? 1.4 : n === 1 ? 0.8 : n === 2 ? 0.3 : 0;
    }
    total += Math.min(ruffs, Math.max(0, trumps - highTrumps - longTrumps));
    return total;
  }

  function botCall(hand) {
    return Math.max(1, Math.min(13, Math.floor(estimateTricks(hand) + 0.3)));
  }

  // Expected tricks for the team if this 6-card hand names the given trump.
  // Weights were fitted to simulated deals played by these bots.
  const W = { base: 5.1, len: 0.43, A: 0.63, K: 0.5, Q: 0.34, J: 0.18, sideA: 0.59, sideK: 0.4, sideVoid: 0.1 };
  function teamFeatures(hand, trump) {
    const trumps = hand.filter((c) => c.s === trump);
    const side = hand.filter((c) => c.s !== trump);
    const has = (r) => (trumps.some((c) => c.r === r) ? 1 : 0);
    return {
      len: trumps.length, A: has(14), K: has(13), Q: has(12), J: has(11),
      sideA: side.filter((c) => c.r === 14).length,
      sideK: side.filter((c) => c.r === 13).length,
      sideVoid: SUITS.filter((s) => s !== trump && !side.some((c) => c.s === s)).length,
    };
  }
  function teamTricks(hand, trump) {
    const f = teamFeatures(hand, trump);
    return Object.keys(f).reduce((sum, k) => sum + f[k] * W[k], W.base);
  }
  const bestTrump = (hand) =>
    SUITS.reduce((a, b) => (teamTricks(hand, b) > teamTricks(hand, a) ? b : a));

  function botBid(game, player) {
    const hand = game.hands[player];
    const min = minBid(game);
    const mustCall = !canPass(game);
    const partnerLast = game.dealer === (player + 2) % 4; // they would be forced to call
    const partnerHolds = game.high && sideOf(game, game.high.player) === sideOf(game, player);
    if (partnerHolds || min > 13) return 0;
    const strong = teamTricks(hand, bestTrump(hand)) - min >= (partnerLast ? 0 : 1.1);
    return strong || mustCall ? min : 0;
  }

  function botCard(game, player) {
    const hand = game.hands[player];
    const { trick, trump } = game;
    const team = game.rules.mode === 'team';
    const legal = legalFor(game, player);
    if (legal.length === 1) return legal[0];

    const seen = new Set();
    const voids = knownOff(game);
    for (const t of game.tricks.concat([trick])) {
      for (const { card } of t) seen.add(card.s + card.r);
    }
    for (const c of hand) seen.add(c.s + c.r);
    const unseenIn = (s) => {
      const out = [];
      for (let r = 2; r <= 14; r++) if (!seen.has(s + r)) out.push(r);
      return out;
    };
    const isBoss = (c) => !unseenIn(c.s).some((r) => r > c.r);
    const trumpsOut = unseenIn(trump).length;
    const count = (s) => hand.filter((c) => c.s === s).length;
    const lowest = (cards) => cards.reduce((a, b) => (b.r < a.r ? b : a));
    const canRuff = (p, s) => s !== trump && trumpsOut > 0 && voids[p].has(s) && !voids[p].has(trump);

    // Throw the least useful card: low, side suit, from a short holding.
    const discard = (cards) => cards.reduce((a, b) => {
      const cost = (c) => c.r + (c.s === trump ? 30 : 0) + (isBoss(c) ? 12 : 0) + count(c.s) * 0.5;
      return cost(b) < cost(a) ? b : a;
    });

    if (!trick.length) {
      const said = saidNow(game);
      const asked = said ? legal.filter((c) => c.s === said.suit) : [];
      if (asked.length) return lowest(asked); // partner asked for this suit
      const others = (team ? [1, 3] : [1, 2, 3]).map((d) => (player + d) % 4);
      const safe = legal.filter((c) => c.s !== trump && isBoss(c) && !others.some((p) => canRuff(p, c.s)));
      if (safe.length) return safe.reduce((a, b) => (count(b.s) < count(a.s) ? b : a));
      // Pull trumps from a strong holding.
      const bossTrumps = legal.filter((c) => c.s === trump && isBoss(c));
      if (bossTrumps.length && trumpsOut > 0 && count(trump) >= 4) return bossTrumps[0];
      const side = legal.filter((c) => c.s !== trump);
      if (team) {
        // Let a partner who is out of a suit trump it.
        const partner = (player + 2) % 4;
        const feed = side.filter((c) => canRuff(partner, c.s) && !others.some((p) => canRuff(p, c.s)));
        if (feed.length) return lowest(feed);
      }
      return side.length ? discard(side) : bossTrumps[0] || lowest(legal);
    }

    const winning = winningPlay(trick, trump);
    const best = winning.card;
    const winners = legal.filter((c) => beats(c, best, trump));
    if (!winners.length) return discard(legal);
    if (team && winning.player === (player + 2) % 4) {
      // Partner is winning: help only if a later opponent could still beat them.
      const losers = legal.filter((c) => !winners.includes(c));
      const next = (player + 1) % 4;
      const safe = trick.length === 3 || (isBoss(best) && !canRuff(next, trick[0].card.s));
      const cover = winners.filter((c) => c.s === best.s && isBoss(c));
      if (!safe && !isBoss(best) && cover.length) return lowest(cover);
      return discard(losers.length ? losers : legal);
    }
    if (trick.length === 3) return lowest(winners);
    if (winners[0].s !== trick[0].card.s) return lowest(winners); // ruffing
    const bosses = winners.filter(isBoss);
    if (bosses.length) return lowest(bosses);
    return game.rules.mustBeat ? lowest(winners) : discard(legal);
  }

  /* ---------- Moves as plain data, shared by the screen, bots and online rooms ---------- */

  function apply(game, player, action) {
    switch (action && action.type) {
      case 'call': return placeCall(game, player, action.n);
      case 'bid': return placeBid(game, player, action.n);
      case 'trump': return chooseTrump(game, player, action.suit);
      case 'play': return playCard(game, player, action.card || {});
      case 'say': return sayPlay(game, player);
      default: throw new Error('Unknown move');
    }
  }

  function botAction(game, player) {
    const hand = game.hands[player];
    if (game.phase === 'call') return { type: 'call', n: botCall(hand) };
    if (game.phase === 'bid') return { type: 'bid', n: botBid(game, player) };
    if (game.phase === 'trump') return { type: 'trump', suit: bestTrump(hand) };
    return { type: 'play', card: botCard(game, player) };
  }

  // Should a bot ask its partner to repeat the suit? Only if it can probably take that trick.
  function botSays(game, player) {
    if (!canSay(game, player)) return false;
    const { suit } = sayChance(game);
    const off = knownOff(game);
    const partner = (player + 2) % 4;
    if (off[partner].has(suit)) return false;
    const seen = new Set(game.tricks.concat([game.trick]).flat().map(({ card }) => card.s + card.r));
    const top = Math.max(...makeDeck().filter((c) => c.s === suit && !seen.has(suit + c.r)).map((c) => c.r));
    const ruffers = [1, 3].map((d) => (player + d) % 4)
      .filter((p) => suit !== game.trump && off[p].has(suit) && !off[p].has(game.trump));
    const hand = game.hands[player];
    if (hand.some((c) => c.s === suit)) return !ruffers.length && hand.some((c) => c.s === suit && c.r === top);
    return suit !== game.trump && !ruffers.length && hand.some((c) => c.s === game.trump);
  }

  const api = {
    apply, botAction, canSay, sayPlay, saidNow, sayChance, botSays,
    SUITS, winningPlay, legalCards, legalFor, knownOff, scoreRound,
    newGame, startRound, placeCall, playCard, finishTrick, botCall, botCard, isWeak,
    minBid, canPass, placeBid, chooseTrump, redeal, botBid, botTrump: bestTrump,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CallBridge = api;
})(typeof window !== 'undefined' ? window : globalThis);
