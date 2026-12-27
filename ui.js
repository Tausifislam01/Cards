(function () {
  'use strict';
  const E = window.CallBridge;
  const $ = (id) => document.getElementById(id);
  // Seats run counter-clockwise: you (bottom), right, top, left.
  const DEFAULT_NAMES = ['You', 'Player 2', 'Player 3', 'Player 4']; // for names left empty
  const savedNames = loadNames();
  let NAMES = DEFAULT_NAMES.slice();
  const GLYPH = { S: '\u2660\uFE0E', H: '\u2665\uFE0E', C: '\u2663\uFE0E', D: '\u2666\uFE0E' };
  const SUIT = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
  const RANK = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const BOT_DELAY = 750, TRICK_PAUSE = 1100, SWEEP = 350, REDEAL_PAUSE = 2400, LISTEN = 2000;
  const ACTING = ['call', 'bid', 'trump', 'play'];

  let game = null;
  let timer = 0; // only one pending step at a time
  let online = null; // { code, token, source, state } while in a room

  const points = (tenths) => (tenths / 10).toFixed(1).replace(/\.0$/, '').replace('-', '\u2212');
  const esc = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const isTeam = () => game.rules.mode === 'team';
  // Scores belong to players in solo and to pairs in team mode.
  const sideNames = () => (isTeam() ? [0, 1].map((p) => `${NAMES[p]} and ${NAMES[p + 2]}`) : NAMES);

  function loadNames() {
    try {
      const saved = JSON.parse(localStorage.getItem('callbridge.players'));
      if (Array.isArray(saved) && saved.length === 4) return saved.map(String);
    } catch { /* storage blocked or damaged: start empty */ }
    return ['', '', '', ''];
  }

  function later(fn, ms) { clearTimeout(timer); timer = setTimeout(fn, ms); }
  function status(text) {
    $('status').textContent = text;
    $('status').classList.toggle('mine', game.turn === 0 && ACTING.includes(game.phase));
  }

  function cardEl(card, tag) {
    const el = document.createElement(tag);
    const rank = RANK[card.r] || card.r;
    const corner = `<span class="corner">${rank}<i>${GLYPH[card.s]}</i></span>`;
    const trump = game ? game.trump : 'S';
    el.className = `card suit-${card.s}${card.s === trump ? ' trump' : ''}`;
    el.innerHTML = `${corner}<span class="pip">${GLYPH[card.s]}</span>${corner}`;
    el.setAttribute('aria-label', `${rank} of ${SUIT[card.s]}`);
    if (tag === 'button') el.type = 'button';
    else el.setAttribute('role', 'img');
    return el;
  }

  // 'bot' or 'away' next to a name in an online room.
  function seatTag(p) {
    if (!online) return '';
    const seat = online.state.seats[(p + online.state.you) % 4];
    return seat.bot ? ' <small>bot</small>' : seat.away ? ' <small>away</small>' : '';
  }

  function seatInfo(p) {
    const said = E.saidNow(game);
    if (said && said.player === p) return `<em class="said">\u201cPlay ${GLYPH[said.suit]}\u201d</em>`;
    if (!isTeam()) return `Call ${game.calls[p] ?? '\u2013'} \u00b7 Won ${game.won[p]}`;
    const bid = game.bids[p];
    if (game.phase === 'bid') return bid === null ? 'Waiting' : bid ? `Calls ${bid}` : 'Passed';
    if (game.high.player === p) return `Called ${game.high.n}`;
    return p === 0 ? 'Your team' : p === 2 ? 'Partner' : 'Opponent';
  }

  // Side suits a player was dealt none of, announced from the deal until the first trick is over.
  function offBadges(p) {
    if (!game.sideOff || game.tricks.length || !game.sideOff[p].length) return '';
    return `<div class="offs">${game.sideOff[p].map((s) =>
      `<span class="off suit-${s}" aria-label="Off in ${SUIT[s]}"><i>${GLYPH[s]}</i> off</span>`).join('')}</div>`;
  }

  function render() {
    $('round').textContent = `Round ${game.round} of ${game.rules.rounds}`;
    for (let p = 0; p < 4; p++) {
      const seat = $('seat-' + p);
      seat.classList.toggle('active', ACTING.includes(game.phase) && game.turn === p);
      seat.innerHTML =
        `<b>${esc(NAMES[p])}${seatTag(p)}</b><span>${seatInfo(p)}</span>` +
        (p ? `<div class="backs" aria-hidden="true">${'<i></i>'.repeat(game.hands[p].length)}</div>` : '') + offBadges(p);
    }
    $('scores').innerHTML = sideNames().map((name, i) => {
      const call = game.calls[i];
      const won = game.won[i];
      const done = call === null ? 0 : Math.min(1, won / call);
      return `<div class="tile${i ? '' : ' me'}${done === 1 ? ' made' : ''}"><b>${esc(name)}</b><strong>${points(game.totals[i])}</strong>` +
        `<span>${call === null ? 'No call yet' : `Won ${won} of ${call}`}</span><div class="bar"><i style="width:${done * 100}%"></i></div></div>`;
    }).join('');
    const mine = E.canSay(game, 0);
    $('btn-say').hidden = !mine;
    if (mine) {
      const { suit } = E.sayChance(game);
      $('btn-say').innerHTML = `Say \u201cPlay <span class="suit-${suit}">${GLYPH[suit]}</span>\u201d`;
      $('btn-say').setAttribute('aria-label', `Ask your partner to play ${SUIT[suit]} again`);
    }
    const t = game.trump;
    $('trump').className = t ? `suit-${t}` : '';
    $('trump').innerHTML = `<small>Trump</small><span aria-hidden="true">${t ? GLYPH[t] : '?'}</span><b>${t ? SUIT[t][0].toUpperCase() + SUIT[t].slice(1) : 'Not yet'}</b>`;
    renderHand();
  }

  function renderHand() {
    const myTurn = game.phase === 'play' && game.turn === 0;
    const legal = myTurn ? E.legalFor(game, 0) : [];
    $('hand').classList.toggle('waiting', !myTurn);
    $('hand').replaceChildren(...game.hands[0].map((card) => {
      const el = cardEl(card, 'button');
      if (myTurn) {
        const ok = legal.includes(card);
        el.classList.add(ok ? 'playable' : 'blocked');
        if (!ok) el.setAttribute('aria-disabled', 'true');
      }
      el.addEventListener('click', () => onCardClick(card));
      return el;
    }));
  }

  function whyBlocked() {
    const led = game.trick[0].card.s;
    const follow = game.hands[0].filter((c) => c.s === led);
    if (!follow.length) return 'You must play a trump that wins the trick.';
    return E.legalFor(game, 0).length < follow.length
      ? `You must play a higher card in ${SUIT[led]}.` : `You must follow ${SUIT[led]}.`;
  }

  function onCardClick(card) {
    if (game.phase !== 'play' || game.turn !== 0) return;
    if (!E.legalFor(game, 0).includes(card)) return status(whyBlocked());
    myMove({ type: 'play', card });
  }

  function addToTrick(player, card) {
    const el = cardEl(card, 'div');
    el.classList.add('p' + player);
    el.dataset.key = card.s + card.r;
    $('trick').append(el);
  }

  const trickCards = () => [...$('trick').querySelectorAll('.card:not(.gone)')];

  // Slide the finished trick to its winner, then remove it.
  function sweepTrick(winner) {
    const cards = trickCards();
    for (const el of cards) el.classList.add('gone', 'to' + winner);
    setTimeout(() => cards.forEach((el) => el.remove()), SWEEP);
  }

  // Make a move in a game running on this device.
  function move(player, action) {
    E.apply(game, player, action);
    if (action.type === 'play') addToTrick(player, action.card);
    render();
    step();
  }

  function myMove(action) {
    if (!online) return move(0, action);
    if (online.busy) return;
    const room = online;
    room.busy = true;
    send(action).catch((err) => {
      if (online !== room) return;
      step();
      status(err.message);
    }).finally(() => { room.busy = false; });
  }

  function sayPlay() {
    if (!E.canSay(game, 0)) return;
    if (online) { myMove({ type: 'say' }); return; }
    E.sayPlay(game, 0);
    render();
    if (game.phase === 'play') step(); // the bot was waiting to hear from you
  }

  // Show a row of buttons; choosing one closes the panel and makes that move.
  function ask(title, options) {
    $('call-title').textContent = title;
    $('call-options').replaceChildren(...options.map(({ label, name, cls, action }) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = cls || '';
      b.setAttribute('aria-label', name);
      b.addEventListener('click', () => {
        $('call-panel').hidden = true;
        myMove(action);
      });
      return b;
    }));
    $('call-panel').hidden = false;
  }

  const numbers = (from, type) => Array.from({ length: 14 - from }, (_, i) => from + i)
    .map((n) => ({ label: n, name: `Call ${n}`, action: { type, n } }));

  // Look at the game state, say what is happening and arrange what comes next.
  // In an online room the server moves things on, so this only shows and asks.
  function step() {
    const p = game.turn;
    const { phase } = game;
    if (ACTING.includes(phase) && p !== 0) {
      status(phase === 'trump' ? `${NAMES[p]} called ${game.high.n} and is choosing trump\u2026`
        : `${NAMES[p]} is ${phase === 'play' ? 'playing' : 'calling'}\u2026`);
      if (!online) later(() => move(p, E.botAction(game, p)), E.canSay(game, 0) ? LISTEN : BOT_DELAY);
    } else if (phase === 'call') {
      status('Your call.');
      ask('How many tricks will you win?', numbers(1, 'call'));
    } else if (phase === 'bid') {
      const pass = { label: 'Pass', name: 'Pass', cls: 'wide', action: { type: 'bid', n: 0 } };
      const canPass = E.canPass(game);
      status(canPass ? 'Your call.' : 'Everyone passed, so you must call.');
      ask('How many tricks will your team win?', [...(canPass ? [pass] : []), ...numbers(E.minBid(game), 'bid')]);
    } else if (phase === 'trump') {
      status(`You won the call with ${game.high.n}.`);
      ask('Choose the trump suit', E.SUITS.map((s) => ({
        label: GLYPH[s], name: SUIT[s], cls: `suit suit-${s}`, action: { type: 'trump', suit: s },
      })));
    } else if (phase === 'play') {
      const said = !game.trick.length && E.saidNow(game);
      status(game.trick.length ? 'Your turn.'
        : said ? `${NAMES[said.player]} says play ${SUIT[said.suit]} again. Your lead.` : 'Your lead. Play any card.');
    } else if (phase === 'redeal') {
      status('Someone has a weak hand. Dealing again\u2026');
      if (!online) later(() => { E.redeal(game); render(); step(); }, REDEAL_PAUSE);
    } else if (phase === 'trickEnd') {
      const best = E.winningPlay(game.trick, game.trump);
      trickCards()[game.trick.indexOf(best)].classList.add('win');
      status(best.player ? `${NAMES[best.player]} wins the trick.` : 'You win the trick.');
      if (!online) {
        const chance = E.sayChance(game);
        if (chance && chance.player !== 0 && E.botSays(game, chance.player)) {
          E.sayPlay(game, chance.player);
          render();
        }
        later(() => {
          sweepTrick(best.player);
          later(() => { E.finishTrick(game); render(); step(); }, SWEEP);
        }, TRICK_PAUSE);
      }
    } else if (online && phase === 'roundEnd' && online.ready) {
      status('Waiting for the other players\u2026');
    } else {
      status(phase === 'gameEnd' ? 'Game over.' : 'Round over.');
      showScores();
    }
  }

  function clearTable() {
    clearTimeout(timer);
    $('trick').replaceChildren();
    $('call-panel').hidden = true;
  }

  function showScores() {
    const over = game.phase === 'gameEnd';
    const top = Math.max(...game.totals);
    const names = sideNames();
    const leaders = names.filter((_, i) => game.totals[i] === top);
    const youWon = game.totals[0] === top;
    const winner = isTeam() ? (youWon ? 'Your team wins!' : `${leaders[0]} win`) : (youWon ? 'You win!' : `${leaders[0]} wins`);
    $('scores-title').textContent = over ? (leaders.length > 1 ? `Tie: ${leaders.join(', ')}` : winner)
      : game.phase === 'roundEnd' ? `Round ${game.round} results` : 'Scores';
    $('btn-continue').textContent = over ? (online ? 'Back to room' : 'New game') : game.phase === 'roundEnd' ? 'Next round' : 'Close';
    const cls = (v) => (v < 0 ? ' class="neg"' : '');
    $('scores-body').innerHTML = !game.history.length ? '<p>No rounds finished yet.</p>' :
      '<table><thead><tr><th scope="col">Round</th>' + names.map((n) => `<th scope="col">${esc(n)}</th>`).join('') +
      '</tr></thead><tbody>' + game.history.map((h, i) => `<tr><td>${i + 1}</td>` + h.points.map((v, p) =>
        `<td${cls(v)}>${points(v)}<small>${h.won[p]} of ${h.calls[p]}</small></td>`).join('') + '</tr>').join('') +
      '</tbody><tfoot><tr><td>Total</td>' + game.totals.map((v) =>
        `<td class="${v === top ? 'lead' : v < 0 ? 'neg' : ''}">${points(v)}</td>`).join('') + '</tr></tfoot></table>';
    if (!$('dlg-scores').open) $('dlg-scores').showModal();
  }

  /* ---------- Start screen ---------- */

  const form = $('dlg-start').querySelector('form');
  const urlCode = () => (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 5);

  let startStep = 1; // 1: which game and with whom, 2: names and rules

  function showMode() {
    const f = form.elements;
    const invited = Boolean(urlCode()); // opened from an invite link: only a name is needed
    const friends = invited || f.where.value === 'friends';
    const team = f.mode.value === 'team';
    const choosing = startStep === 1 && !invited;
    $('step-1').hidden = !choosing;
    $('step-2').hidden = choosing;
    $('rounds').hidden = invited;
    $('join').hidden = !friends || !choosing;
    for (const el of form.querySelectorAll('.bot-name')) el.hidden = friends;
    $('names-title').textContent = friends ? 'Your name' : 'Names';
    $('name-hint').hidden = !friends;
    $('tag-0').hidden = friends;
    $('must-beat').hidden = invited;
    $('solo-rules').hidden = team || invited;
    $('team-note').hidden = !team || invited;
    $('tag-2').textContent = team ? 'Partner' : 'Across';
    form.querySelector('h2').textContent = invited ? `Join room ${urlCode()}`
      : choosing ? 'New game' : `${team ? 'Team Call Bridge' : 'Call Bridge'} with ${friends ? 'real players' : 'bots'}`;
    $('btn-deal').textContent = choosing ? (friends ? 'Create a room' : 'Next') : invited ? 'Join' : friends ? 'Create and get link' : 'Deal the cards';
    $('btn-cancel').hidden = choosing && !game;
    $('btn-cancel').textContent = choosing || invited ? 'Cancel' : 'Back';
  }

  function goToStep(n) {
    startStep = n;
    $('start-error').textContent = '';
    showMode();
    $('dlg-start').scrollTop = 0;
    form.querySelector('h2').focus(); // so the new step is read out
  }

  function openStart(error = '') {
    savedNames.forEach((name, p) => { form.elements['name' + p].value = name; });
    $('start-error').textContent = error;
    startStep = 1;
    showMode();
    if (!$('dlg-start').open) $('dlg-start').showModal();
    if (urlCode()) form.elements.name0.select();
  }

  function saveNames() {
    const f = form.elements;
    savedNames.forEach((_, p) => { savedNames[p] = f['name' + p].value.trim(); });
    try { localStorage.setItem('callbridge.players', JSON.stringify(savedNames)); } catch { /* not saved */ }
  }

  const chosenRules = () => ({
    mode: form.elements.mode.value,
    rounds: Number(form.elements.rounds.value),
    extraTenths: Number(form.elements.extraTenths.value),
    mustBeat: form.elements.mustBeat.checked,
    redealWeak: form.elements.redealWeak.checked,
  });

  function startLocal() {
    clearTable();
    NAMES = savedNames.map((name, p) => name || DEFAULT_NAMES[p]);
    game = E.newGame(chosenRules());
    $('dlg-start').close();
    render();
    step();
  }

  /* ---------- Online rooms ---------- */

  let share = { local: false, share: null };

  async function post(path, body) {
    let res;
    try {
      res = await fetch('api/rooms' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch { throw new Error('Could not reach the server.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  const send = (action) => post(`/${online.code}/act`, { token: online.token, action });

  function remember(room) {
    try {
      if (room) sessionStorage.setItem('callbridge.room', JSON.stringify(room));
      else sessionStorage.removeItem('callbridge.room');
    } catch { /* a refresh won't rejoin */ }
  }

  function setUrl(code) {
    history.replaceState(null, '', code ? `?room=${code}` : location.pathname);
  }

  async function enterRoom(code) {
    saveNames();
    const name = savedNames[0];
    if (!name) {
      form.elements.name0.focus();
      $('start-error').textContent = 'Type your name first, so others know who you are.';
      return;
    }
    $('start-error').textContent = '';
    $('btn-deal').disabled = true;
    try {
      connect(code ? await post(`/${encodeURIComponent(code)}/join`, { name }) : await post('', { name, options: chosenRules() }));
    } catch (err) {
      $('start-error').textContent = err.message;
      form.elements.name0.select();
    } finally { $('btn-deal').disabled = false; }
  }

  // Cloudflare rooms use a WebSocket. This gives it the same shape as an EventSource.
  function openSocket(url) {
    const source = { readyState: EventSource.CONNECTING, onmessage: null, onerror: null };
    let ws;
    let retry;
    const open = () => {
      ws = new WebSocket(url);
      ws.onopen = () => { source.readyState = EventSource.OPEN; };
      ws.onmessage = (e) => source.onmessage(e);
      ws.onclose = (e) => {
        if (source.readyState === EventSource.CLOSED) return;
        const gone = e.code === 4000; // the server no longer knows this room or seat
        source.readyState = gone ? EventSource.CLOSED : EventSource.CONNECTING;
        if (gone) clearInterval(hello);
        else retry = setTimeout(open, 2000);
        source.onerror();
      };
    };
    const hello = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('hello'); }, 25000);
    source.close = () => {
      source.readyState = EventSource.CLOSED;
      clearInterval(hello);
      clearTimeout(retry);
      ws.close();
    };
    open();
    return source;
  }

  function connect({ code, token, socket }) {
    clearTable();
    game = null;
    remember({ code, token, socket });
    setUrl(code);
    const url = new URL(`api/rooms/${code}/events?token=${token}`, location.href);
    if (socket) url.protocol = url.protocol.replace('http', 'ws');
    const source = socket ? openSocket(url) : new EventSource(url);
    online = { code, token, source, state: null, ready: false, inLobby: false, busy: false };
    $('btn-new').textContent = 'Leave room';
    source.onmessage = (e) => receive(JSON.parse(e.data));
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        // Also fires while the page itself is closing; the delay lets a refresh keep its seat.
        setTimeout(() => {
          if (online && online.source === source) exitRoom('That room is closed, or you are no longer in it.');
        }, 500);
      } else if (game) status('Connection lost. Reconnecting\u2026');
    };
  }

  function exitRoom(message) {
    online.source.close();
    online = null;
    game = null;
    remember(null);
    setUrl('');
    clearTable();
    for (const id of ['dlg-lobby', 'dlg-scores']) $(id).close();
    $('btn-new').textContent = 'New game';
    openStart(message);
  }

  function leaveRoom() {
    send({ type: 'leave' }).catch(() => { /* the server drops us anyway */ });
    exitRoom();
  }

  // The server sends the whole room, as seen from our seat, after every change.
  function receive(state) {
    const before = game;
    online.state = state;
    if ($('dlg-start').open) $('dlg-start').close();
    if (!state.game) return showLobby();
    game = state.game;
    NAMES = [0, 1, 2, 3].map((i) => state.seats[(i + state.you) % 4].name);
    if (game.phase !== 'roundEnd') online.ready = false;
    if (game.phase === 'gameEnd') {
      if (online.inLobby) return showLobby();
    } else {
      online.inLobby = false;
      $('dlg-lobby').close();
      if (before && ['roundEnd', 'gameEnd'].includes(before.phase) && game.phase !== before.phase) $('dlg-scores').close();
    }
    syncTrick();
    $('call-panel').hidden = true;
    render();
    step();
  }

  // Bring the cards on the table in line with the latest state.
  function syncTrick() {
    const want = game.trick.map(({ card }) => card.s + card.r);
    if (trickCards().some((el, i) => el.dataset.key !== want[i])) {
      const last = game.tricks[game.tricks.length - 1];
      sweepTrick(last ? E.winningPlay(last, game.trump).player : 0);
    }
    game.trick.slice(trickCards().length).forEach(({ player, card }) => addToTrick(player, card));
  }

  function showLobby() {
    const { code, seats, you, host, options } = online.state;
    const team = options.mode === 'team';
    const base = share.share ? share.share + '/' : location.origin + location.pathname;
    $('lobby-code').textContent = code;
    $('lobby-info').textContent = `${team ? 'Team Call Bridge' : 'Call Bridge'}, ${options.rounds} rounds. ` +
      `${options.mustBeat ? 'You must play higher if you can.' : 'You don\'t have to play higher.'} Bots play the empty seats.`;
    $('share-link').value = `${base}?room=${code}`;
    $('share-note').textContent = share.local && !share.share
      ? 'This link only works on this computer. To invite others, start the server with: node serve.js --lan' : '';
    $('lobby-seats').innerHTML = (team ? [0, 2, 1, 3] : [0, 1, 2, 3]).map((i) => {
      const s = seats[i];
      const notes = [team && `Team ${i % 2 ? 'B' : 'A'}`, i === host && 'host', s.away && 'away'].filter(Boolean).join(', ');
      return `<li class="${i === you ? 'you' : ''}"><b>${s.bot ? 'Empty seat' : esc(s.name)}</b><span>${notes}</span>` +
        (s.bot ? `<button type="button" data-seat="${i}">Sit here</button>` : '') + '</li>';
    }).join('');
    const isHost = you === host;
    $('btn-start').disabled = !isHost;
    $('btn-start').textContent = isHost ? 'Start game' : `Waiting for ${seats[host].name}\u2026`;
    if (!$('dlg-lobby').open) {
      $('lobby-error').textContent = '';
      $('dlg-lobby').showModal();
    }
  }

  const lobbyAct = (action) => {
    $('lobby-error').textContent = '';
    send(action).catch((err) => { $('lobby-error').textContent = err.message; });
  };

  async function copyLink() {
    const field = $('share-link');
    field.select();
    try { await navigator.clipboard.writeText(field.value); } catch { document.execCommand('copy'); }
    $('btn-copy').textContent = 'Copied';
    setTimeout(() => { $('btn-copy').textContent = 'Copy link'; }, 1500);
  }

  /* ---------- Buttons ---------- */

  // Closing the scores (button or Escape) moves on when a round or game has ended.
  $('dlg-scores').addEventListener('close', () => {
    if (!game) return;
    if (game.phase === 'roundEnd') {
      if (!online) { E.startRound(game); render(); step(); return; }
      online.ready = true;
      step();
      send({ type: 'ready' }).catch(() => { /* the round starts by itself later */ });
    } else if (game.phase === 'gameEnd') {
      if (!online) return openStart();
      online.inLobby = true;
      showLobby();
    }
  });
  $('btn-continue').addEventListener('click', () => $('dlg-scores').close());
  $('btn-say').addEventListener('click', sayPlay);
  $('btn-scores').addEventListener('click', () => { if (game) showScores(); });
  $('btn-rules').addEventListener('click', () => $('dlg-rules').showModal());
  $('btn-new').addEventListener('click', () => {
    if (!online) openStart();
    else if (window.confirm('Leave this room? A bot will take your seat.')) leaveRoom();
  });
  $('btn-cancel').addEventListener('click', () => {
    if (urlCode()) { setUrl(''); openStart(); }
    else if (startStep === 2) goToStep(1);
    else $('dlg-start').close();
  });
  $('dlg-start').addEventListener('cancel', (e) => { if (!game) e.preventDefault(); });
  $('dlg-lobby').addEventListener('cancel', (e) => e.preventDefault());
  $('btn-leave').addEventListener('click', leaveRoom);
  $('btn-start').addEventListener('click', () => lobbyAct({ type: 'start' }));
  $('btn-copy').addEventListener('click', copyLink);
  $('lobby-seats').addEventListener('click', (e) => {
    if (e.target.dataset.seat) lobbyAct({ type: 'sit', seat: Number(e.target.dataset.seat) });
  });
  const joinTyped = () => {
    const code = form.elements.code.value.trim().toUpperCase();
    if (!code) $('start-error').textContent = 'Type the room code first.';
    else { setUrl(encodeURIComponent(code)); goToStep(2); form.elements.name0.select(); } // now ask for a name
  };
  $('btn-join').addEventListener('click', joinTyped);
  form.elements.code.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); joinTyped(); }
  });
  form.addEventListener('change', showMode);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (urlCode()) return enterRoom(urlCode());
    if (startStep === 1) return goToStep(2);
    if (form.elements.where.value === 'friends') return enterRoom('');
    saveNames();
    startLocal();
  });

  $('hero').append(...[[14, 'S'], [13, 'H'], [12, 'S'], [11, 'D']].map(([r, s]) => cardEl({ r, s }, 'div')));

  // Rooms need the game server; without it (a static site, or a double-clicked file) only bots work.
  fetch('api/online').then((res) => (res.ok ? res.json() : Promise.reject())).then((info) => { share = info; })
    .catch(() => {
      form.querySelector('[name=where][value=friends]').disabled = true;
      $('online-hint').textContent = 'Needs the game server (node serve.js)';
    });

  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('callbridge.room')); } catch { /* none */ }
  if (saved && (!urlCode() || urlCode() === saved.code)) connect(saved);
  else openStart();
})();
