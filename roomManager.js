const crypto = require('crypto');
const {
  GAME_TYPES,
  DRAW_WORDS,
  maskWord,
  pickRandomQuizSet,
  pickRandomScrambleSet,
  checkConnect4Winner,
  rpsWinner,
} = require('./gameData');
const {
  createInitialCoins,
  simulateShot,
} = require('./carromPhysics');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WIN_LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const TURN_DURATION_MS = 20000;
const DRAW_DURATION_MS = 60000;
const RPS_ROUND_DURATION_MS = 15000;
const QUIZ_QUESTION_MS = 15000;
const QUIZ_REVEAL_MS = 1800;
const SCRAMBLE_DURATION_MS = 20000;
const SCRAMBLE_REVEAL_MS = 1600;
const CANDY_DURATION_MS = 120000; // 2-minute battle
const RECONNECT_GRACE_MS = 30000;
const MAX_CHAT_HISTORY = 50;
const MAX_SPECTATORS = 6;
const MAX_DRAW_STROKES = 250;
const ALLOWED_RPS = new Set(['rock', 'paper', 'scissors']);
const ALLOWED_EMOJIS = new Set([
  '😂', '🔥', '👏', '😮', '😎', '💔', '🎉', '❤️', '👀', 'GG!', 'Hurry!', 'Nice!',
]);

function sanitizeName(raw) {
  const cleaned = String(raw || '')
    .replace(/[^\p{L}\p{N}\s._-]/gu, '')
    .trim()
    .slice(0, 18);
  return cleaned || 'Player';
}

function sanitizeAvatar(raw) {
  const id = Number.parseInt(raw, 10);
  if (Number.isNaN(id) || id < 0 || id > 7) return 0;
  return id;
}

function sanitizeGameType(raw) {
  const g = String(raw || '').trim();
  return GAME_TYPES.includes(g) ? g : 'tic_tac_toe';
}

function checkWinner(board) {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a], winLine: line };
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { winner: 'DRAW', winLine: null };
  }
  return { winner: null, winLine: null };
}

class RoomManager {
  constructor(options = {}) {
    this.turnDurationMs = options.turnDurationMs ?? TURN_DURATION_MS;
    this.drawDurationMs = options.drawDurationMs ?? DRAW_DURATION_MS;
    this.rpsRoundDurationMs = options.rpsRoundDurationMs ?? RPS_ROUND_DURATION_MS;
    this.quizQuestionMs = options.quizQuestionMs ?? QUIZ_QUESTION_MS;
    this.quizRevealMs = options.quizRevealMs ?? QUIZ_REVEAL_MS;
    this.scrambleDurationMs = options.scrambleDurationMs ?? SCRAMBLE_DURATION_MS;
    this.scrambleRevealMs = options.scrambleRevealMs ?? SCRAMBLE_REVEAL_MS;
    this.candyDurationMs = options.candyDurationMs ?? CANDY_DURATION_MS;
    this.reconnectGraceMs = options.reconnectGraceMs ?? RECONNECT_GRACE_MS;
    this.onBroadcast = options.onBroadcast ?? (() => {});
    this.onSendToClient = options.onSendToClient ?? null;
    this.onMatchFinished = options.onMatchFinished ?? (() => {});
    this.rooms = new Map();
    this.clientToRoom = new Map();
    this.quickMatchQueue = [];
    this.turnTimers = new Map();
    this.phaseTimers = new Map();
    this.disconnectTimers = new Map();
  }

  generateCode() {
    for (let attempt = 0; attempt < 100; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Could not generate unique room code');
  }

  createRoom(clientId, profile, { isPublic = true, title = '', gameType = 'tic_tac_toe' } = {}) {
    this.leaveCurrentRoom(clientId);
    this.removeFromQueue(clientId);

    const code = this.generateCode();
    const player = this._buildMember(clientId, profile, {
      symbol: 'X',
      isHost: true,
      ready: true,
      isSpectator: false,
    });

    const gType = sanitizeGameType(gameType);
    const cleanTitle = String(title || '').trim().slice(0, 28) || `${player.name}'s Room`;
    const room = {
      code,
      title: cleanTitle,
      gameType: gType,
      isPublic: Boolean(isPublic),
      hostId: clientId,
      phase: 'lobby',
      round: 0,
      players: [player],
      spectators: [],
      chat: [this._sysMessage(`${player.name} created room ${code}`)],
      game: this._freshGame('X'),
      drawState: null,
      rpsState: null,
      quizState: null,
      candyState: null,
      connect4State: null,
      scrambleState: null,
      carromState: null,
      rematchVotes: new Set(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.rooms.set(code, room);
    this.clientToRoom.set(clientId, code);
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  joinRoom(clientId, profile, rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: 'Room not found. Check the 6-character code.' };
    }

    const existingMember = this._findMember(room, clientId);
    if (existingMember) {
      this._clearDisconnectTimer(code, clientId);
      existingMember.connected = true;
      existingMember.name = sanitizeName(profile?.name ?? existingMember.name);
      existingMember.avatarId = sanitizeAvatar(profile?.avatarId ?? existingMember.avatarId);
      this.clientToRoom.set(clientId, code);
      room.updatedAt = Date.now();
      this._emitRoom(room);
      return { ok: true, room: this.serializeRoom(room, clientId), reconnected: true };
    }

    this.leaveCurrentRoom(clientId);
    this.removeFromQueue(clientId);

    if (room.players.length < 2) {
      const takenSymbol = room.players[0]?.symbol;
      const symbol = takenSymbol === 'X' ? 'O' : 'X';
      const player = this._buildMember(clientId, profile, {
        symbol,
        isHost: false,
        ready: false,
        isSpectator: false,
      });
      room.players.push(player);
      this._pushChat(room, this._sysMessage(`${player.name} joined the match seat!`));
    } else if (room.spectators.length < MAX_SPECTATORS) {
      const spectator = this._buildMember(clientId, profile, {
        symbol: null,
        isHost: false,
        ready: false,
        isSpectator: true,
      });
      room.spectators.push(spectator);
      this._pushChat(room, this._sysMessage(`${spectator.name} joined to watch!`));
    } else {
      return { ok: false, error: 'This room is completely full.' };
    }

    this.clientToRoom.set(clientId, code);
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  quickMatch(clientId, profile, { gameType } = {}) {
    this.removeFromQueue(clientId);
    this.leaveCurrentRoom(clientId);

    for (const room of this.rooms.values()) {
      const matchesGame = !gameType || room.gameType === sanitizeGameType(gameType);
      if (room.isPublic && room.phase === 'lobby' && room.players.length === 1 && matchesGame) {
        return this.joinRoom(clientId, profile, room.code);
      }
    }

    return this.createRoom(clientId, profile, {
      isPublic: true,
      gameType: gameType || 'tic_tac_toe',
      title: `${sanitizeName(profile?.name)}'s Quick Room`,
    });
  }

  removeFromQueue(clientId) {
    this.quickMatchQueue = this.quickMatchQueue.filter((q) => q.clientId !== clientId);
  }

  setGameType(clientId, rawGameType) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not in a room.' };
    if (room.hostId !== clientId) return { ok: false, error: 'Only the host can change the game.' };
    if (room.phase === 'playing') return { ok: false, error: 'Finish the current round first.' };

    const gType = sanitizeGameType(rawGameType);
    room.gameType = gType;
    room.phase = 'lobby';
    room.rematchVotes.clear();
    this._clearTimers(room.code);
    this._pushChat(room, this._sysMessage(`Game switched to ${this._gameLabel(gType)}.`));
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  toggleReady(clientId) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a player in a room.' };
    if (room.phase === 'playing') return { ok: false, error: 'Game already in progress.' };

    player.ready = !player.ready;
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  swapSides(clientId) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not in a room.' };
    if (room.hostId !== clientId) return { ok: false, error: 'Only the host can swap sides.' };
    if (room.phase === 'playing') return { ok: false, error: 'Cannot swap sides during a game.' };

    if (room.players.length === 2) {
      const [p1, p2] = room.players;
      const tmp = p1.symbol;
      p1.symbol = p2.symbol;
      p2.symbol = tmp;
    } else if (room.players.length === 1) {
      room.players[0].symbol = room.players[0].symbol === 'X' ? 'O' : 'X';
    }
    this._pushChat(room, this._sysMessage('Host swapped X and O seats.'));
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  startGame(clientId) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not in a room.' };
    if (room.hostId !== clientId) return { ok: false, error: 'Only the host can start the game.' };
    if (room.players.length < 2) return { ok: false, error: 'Waiting for a second player to join.' };
    if (room.phase === 'playing') return { ok: false, error: 'Game is already running.' };

    this._beginRound(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  returnToLobby(clientId) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not in a room.' };
    if (room.hostId !== clientId) return { ok: false, error: 'Only the host can return to lobby.' };
    this._clearTimers(room.code);
    room.phase = 'lobby';
    room.rematchVotes.clear();
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  _beginRound(room) {
    this._clearTimers(room.code);
    room.phase = 'playing';
    room.round += 1;
    room.rematchVotes.clear();
    for (const p of room.players) p.ready = true;

    room.drawState = null;
    room.rpsState = null;
    room.quizState = null;
    room.candyState = null;
    room.connect4State = null;
    room.scrambleState = null;
    room.carromState = null;

    if (room.gameType === 'tic_tac_toe') {
      const firstTurn = room.round % 2 === 1 ? 'X' : 'O';
      room.game = this._freshGame(firstTurn);
      room.game.turnEndsAt = this.turnDurationMs > 0 ? Date.now() + this.turnDurationMs : null;
      this._pushChat(room, this._sysMessage(`Round ${room.round} started! ${firstTurn} goes first.`));
      this._scheduleTurnTimer(room);
    } else if (room.gameType === 'draw_guess') {
      const drawerIdx = (room.round - 1) % room.players.length;
      const drawer = room.players[drawerIdx];
      const pick = DRAW_WORDS[crypto.randomInt(0, DRAW_WORDS.length)];
      room.drawState = {
        drawerId: drawer.id,
        word: pick.word,
        category: pick.category,
        hint: maskWord(pick.word),
        strokes: [],
        endsAt: this.drawDurationMs > 0 ? Date.now() + this.drawDurationMs : null,
        durationMs: this.drawDurationMs,
        guessedById: null,
        guessedByName: null,
        winnerId: null,
      };
      this._pushChat(room, this._sysMessage(`Draw & Guess! ${drawer.name} is drawing (${pick.category}).`));
      this._schedulePhaseTimer(room, this.drawDurationMs, () => {
        if (room.phase !== 'playing' || !room.drawState) return;
        room.phase = 'finished';
        room.drawState.endsAt = null;
        this._pushChat(room, this._sysMessage(`Time up! The word was "${room.drawState.word}".`));
        room.updatedAt = Date.now();
        this._emitRoom(room);
      });
    } else if (room.gameType === 'rps') {
      const scores = {};
      for (const p of room.players) scores[p.id] = 0;
      room.rpsState = {
        targetWins: 3,
        roundNum: 1,
        scores,
        picks: {},
        lastRound: null,
        endsAt: this.rpsRoundDurationMs > 0 ? Date.now() + this.rpsRoundDurationMs : null,
        durationMs: this.rpsRoundDurationMs,
        winnerId: null,
        history: [],
      };
      this._pushChat(room, this._sysMessage('Rock Paper Scissors! First to 3 wins.'));
      this._scheduleRpsTimer(room);
    } else if (room.gameType === 'quiz') {
      const questions = pickRandomQuizSet(5);
      const scores = {};
      for (const p of room.players) scores[p.id] = 0;
      room.quizState = {
        questions,
        index: 0,
        scores,
        answers: {},
        revealed: false,
        firstCorrectId: null,
        endsAt: this.quizQuestionMs > 0 ? Date.now() + this.quizQuestionMs : null,
        durationMs: this.quizQuestionMs,
        winnerId: null,
      };
      this._pushChat(room, this._sysMessage('Trivia Race! 5 questions — fastest correct gets +2 pts.'));
      this._scheduleQuizTimer(room);
    } else if (room.gameType === 'candy_match') {
      const scores = {};
      const combos = {};
      for (const p of room.players) {
        scores[p.id] = 0;
        combos[p.id] = 0;
      }
      room.candyState = {
        scores,
        combos,
        endsAt: this.candyDurationMs > 0 ? Date.now() + this.candyDurationMs : null,
        durationMs: this.candyDurationMs,
        winnerId: null,
      };
      this._pushChat(room, this._sysMessage('Candy Match 2-Minute Battle! Highest score wins +50 coins.'));
      this._schedulePhaseTimer(room, this.candyDurationMs, () => {
        this._finishCandyMatch(room);
      });
    } else if (room.gameType === 'connect4') {
      const firstTurn = room.round % 2 === 1 ? 'X' : 'O';
      room.connect4State = {
        board: Array(42).fill(null), // 6 rows x 7 cols
        turn: firstTurn,
        winner: null,
        winLine: null,
        lastMoveIndex: null,
        turnEndsAt: this.turnDurationMs > 0 ? Date.now() + this.turnDurationMs : null,
        durationMs: this.turnDurationMs,
      };
      this._pushChat(room, this._sysMessage(`Connect 4 started! ${firstTurn} drops first.`));
      this._scheduleConnect4Timer(room);
    } else if (room.gameType === 'word_scramble') {
      const words = pickRandomScrambleSet(5);
      const scores = {};
      for (const p of room.players) scores[p.id] = 0;
      room.scrambleState = {
        words,
        index: 0,
        scores,
        revealed: false,
        solvedById: null,
        solvedByName: null,
        endsAt: this.scrambleDurationMs > 0 ? Date.now() + this.scrambleDurationMs : null,
        durationMs: this.scrambleDurationMs,
        winnerId: null,
      };
      this._pushChat(room, this._sysMessage('Word Scramble! 5 words — first to unscramble gets +2 pts!'));
      this._scheduleScrambleTimer(room);
    } else if (room.gameType === 'carrom') {
      const firstTurn = room.round % 2 === 1 ? 'X' : 'O';
      const carromTurnMs = 30000;
      room.carromState = {
        coins: createInitialCoins().map((c) => ({
          id: c.id,
          color: c.color,
          x: c.x,
          y: c.y,
          pocketed: false,
        })),
        turn: firstTurn,
        scores: { X: 0, O: 0 },
        seq: 0,
        lastShot: null,
        lastSummary: 'Break the rack! Queen is worth +3 pts.',
        winner: null,
        turnEndsAt: this.turnDurationMs > 0 ? Date.now() + carromTurnMs : null,
        durationMs: carromTurnMs,
      };
      this._pushChat(room, this._sysMessage(`Carrom Board started! ${firstTurn === 'X' ? 'White' : 'Black'} breaks first (Queen +3 pts).`));
      this._scheduleCarromTimer(room);
    }

    room.updatedAt = Date.now();
    this._emitRoom(room);
  }

  // --- Connect 4 (7x6) ---
  dropConnect4(clientId, col) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'connect4' || room.phase !== 'playing' || !room.connect4State) {
      return { ok: false, error: 'Not in an active Connect 4 match.' };
    }
    const c = Number(col);
    if (!Number.isInteger(c) || c < 0 || c > 6) return { ok: false, error: 'Invalid column.' };
    if (room.connect4State.turn !== player.symbol) return { ok: false, error: 'Wait for your turn!' };

    let targetRow = -1;
    for (let r = 5; r >= 0; r--) {
      if (room.connect4State.board[r * 7 + c] === null) {
        targetRow = r;
        break;
      }
    }
    if (targetRow === -1) return { ok: false, error: 'Column is full!' };

    return this._applyConnect4Move(room, player, targetRow * 7 + c);
  }

  _applyConnect4Move(room, player, idx) {
    const cs = room.connect4State;
    cs.board[idx] = player.symbol;
    cs.lastMoveIndex = idx;

    const { winner, winLine } = checkConnect4Winner(cs.board);
    if (winner) {
      this._clearTimers(room.code);
      room.phase = 'finished';
      cs.winner = winner;
      cs.winLine = winLine;
      cs.turnEndsAt = null;
      if (winner === 'DRAW') {
        this._pushChat(room, this._sysMessage('Connect 4 ended in a draw!'));
      } else {
        const w = room.players.find((p) => p.symbol === winner);
        const l = room.players.find((p) => p.symbol !== winner);
        this._awardWinner(room, w, l, `${w?.name || winner} connected 4! +50 coins`);
      }
    } else {
      cs.turn = cs.turn === 'X' ? 'O' : 'X';
      cs.turnEndsAt = this.turnDurationMs > 0 ? Date.now() + this.turnDurationMs : null;
      this._scheduleConnect4Timer(room);
    }

    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, player.id) };
  }

  _scheduleConnect4Timer(room) {
    this._schedulePhaseTimer(room, this.turnDurationMs, () => {
      if (room.phase !== 'playing' || !room.connect4State) return;
      const cs = room.connect4State;
      const validCols = [];
      for (let c = 0; c < 7; c++) {
        if (cs.board[c] === null) validCols.push(c);
      }
      const active = room.players.find((p) => p.symbol === cs.turn);
      if (!active || validCols.length === 0) return;
      const col = validCols[crypto.randomInt(0, validCols.length)];
      let row = 5;
      for (let r = 5; r >= 0; r--) {
        if (cs.board[r * 7 + col] === null) {
          row = r;
          break;
        }
      }
      this._pushChat(room, this._sysMessage(`Time up! Auto-dropped for ${active.name}.`));
      this._applyConnect4Move(room, active, row * 7 + col);
    });
  }

  // --- Carrom Board ---
  shootCarrom(clientId, { strikerX, vx, vy } = {}) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'carrom' || room.phase !== 'playing' || !room.carromState) {
      return { ok: false, error: 'Not in an active Carrom game.' };
    }
    const cs = room.carromState;
    if (cs.turn !== player.symbol) {
      return { ok: false, error: 'Wait for your turn to shoot!' };
    }
    const speed = Math.hypot(Number(vx) || 0, Number(vy) || 0);
    if (speed < 0.08) {
      return { ok: false, error: 'Pull back harder to flick the striker!' };
    }

    this._clearTimers(room.code);
    const shooter = player.symbol;
    const other = shooter === 'X' ? 'O' : 'X';
    const myColor = shooter === 'X' ? 'white' : 'black';
    const oppColor = shooter === 'X' ? 'black' : 'white';

    const sim = simulateShot(cs.coins, {
      turn: shooter,
      strikerX,
      vx,
      vy,
    });

    cs.coins = sim.coins;
    cs.seq += 1;
    cs.lastShot = {
      seq: cs.seq,
      by: shooter,
      strikerX: sim.clampedShot.strikerX,
      vx: sim.clampedShot.vx,
      vy: sim.clampedShot.vy,
      pocketedColors: sim.pocketedColors,
      foul: sim.foul,
    };

    let ownPocketed = 0;
    let oppPocketed = 0;
    let queenPocketed = false;
    for (const col of sim.pocketedColors) {
      if (col === 'queen') {
        queenPocketed = true;
        cs.scores[shooter] += 3;
      } else if (col === myColor) {
        ownPocketed += 1;
        cs.scores[shooter] += 1;
      } else if (col === oppColor) {
        oppPocketed += 1;
        cs.scores[other] += 1;
      }
    }

    if (sim.foul) {
      cs.scores[shooter] = Math.max(0, cs.scores[shooter] - 1);
    }

    // Build crisp summary message
    const parts = [];
    if (queenPocketed) parts.push('👑 QUEEN +3!');
    if (ownPocketed > 0) parts.push(`+${ownPocketed} own`);
    if (oppPocketed > 0) parts.push(`+${oppPocketed} to rival`);
    if (sim.foul) parts.push('FOUL! (-1)');
    cs.lastSummary = parts.length > 0 ? `${player.name}: ${parts.join(' • ')}` : `${player.name} missed — next turn`;

    const whiteLeft = cs.coins.filter((c) => c.color === 'white' && !c.pocketed).length;
    const blackLeft = cs.coins.filter((c) => c.color === 'black' && !c.pocketed).length;

    if (whiteLeft === 0 || blackLeft === 0) {
      room.phase = 'finished';
      cs.turnEndsAt = null;
      let winnerSym;
      if (cs.scores.X > cs.scores.O) winnerSym = 'X';
      else if (cs.scores.O > cs.scores.X) winnerSym = 'O';
      else winnerSym = whiteLeft === 0 ? 'X' : 'O';
      cs.winner = winnerSym;
      const winPlayer = room.players.find((p) => p.symbol === winnerSym);
      const losePlayer = room.players.find((p) => p.symbol !== winnerSym);
      if (winPlayer) {
        this._awardWinner(
          room,
          winPlayer,
          losePlayer || null,
          `🎯 ${winPlayer.name} won Carrom (${cs.scores.X}-${cs.scores.O})! +50 coins`
        );
      }
    } else {
      const keepTurn = !sim.foul && (ownPocketed > 0 || queenPocketed);
      cs.turn = keepTurn ? shooter : other;
      cs.turnEndsAt = this.turnDurationMs > 0 ? Date.now() + cs.durationMs : null;
      this._scheduleCarromTimer(room);
    }

    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, shot: cs.lastShot, winner: cs.winner };
  }

  _scheduleCarromTimer(room) {
    if (!room.carromState || this.turnDurationMs <= 0) return;
    this._schedulePhaseTimer(room, room.carromState.durationMs, () => {
      if (room.phase !== 'playing' || !room.carromState) return;
      const cs = room.carromState;
      const active = room.players.find((p) => p.symbol === cs.turn);
      cs.turn = cs.turn === 'X' ? 'O' : 'X';
      cs.lastSummary = `${active?.name || 'Player'} timed out — turn passed!`;
      cs.turnEndsAt = Date.now() + cs.durationMs;
      this._scheduleCarromTimer(room);
      room.updatedAt = Date.now();
      this._emitRoom(room);
    });
  }

  // --- Word Scramble ---
  submitScrambleGuess(clientId, rawGuess) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'word_scramble' || room.phase !== 'playing' || !room.scrambleState) {
      return { ok: false, error: 'Not in an active Word Scramble round.' };
    }
    const ss = room.scrambleState;
    if (ss.revealed) return { ok: false, error: 'Word already revealed.' };

    const clean = String(rawGuess || '').trim().toLowerCase();
    if (!clean) return { ok: false, error: 'Enter a word guess.' };
    const current = ss.words[ss.index];
    if (!current) return { ok: false, error: 'No active word.' };

    if (clean === current.word.toLowerCase()) {
      ss.scores[player.id] = (ss.scores[player.id] || 0) + 2;
      ss.solvedById = player.id;
      ss.solvedByName = player.name;
      this._pushChat(room, this._sysMessage(`⚡ ${player.name} solved "${current.word.toUpperCase()}"! +2 pts`));
      this._revealScrambleWord(room);
      return { ok: true, correct: true };
    }
    return { ok: true, correct: false };
  }

  _revealScrambleWord(room) {
    this._clearTimers(room.code);
    const ss = room.scrambleState;
    if (!ss) return;
    ss.revealed = true;
    ss.endsAt = null;
    room.updatedAt = Date.now();
    this._emitRoom(room);

    this._schedulePhaseTimer(room, this.scrambleRevealMs, () => {
      if (!room.scrambleState || room.phase !== 'playing') return;
      if (ss.index + 1 >= ss.words.length) {
        this._finishScramble(room);
      } else {
        ss.index += 1;
        ss.revealed = false;
        ss.solvedById = null;
        ss.solvedByName = null;
        ss.endsAt = this.scrambleDurationMs > 0 ? Date.now() + this.scrambleDurationMs : null;
        this._scheduleScrambleTimer(room);
        room.updatedAt = Date.now();
        this._emitRoom(room);
      }
    });
  }

  _scheduleScrambleTimer(room) {
    this._schedulePhaseTimer(room, this.scrambleDurationMs, () => {
      if (room.phase !== 'playing' || !room.scrambleState || room.scrambleState.revealed) return;
      const w = room.scrambleState.words[room.scrambleState.index];
      if (w) this._pushChat(room, this._sysMessage(`Time up! The word was "${w.word.toUpperCase()}".`));
      this._revealScrambleWord(room);
    });
  }

  _finishScramble(room) {
    const ss = room.scrambleState;
    if (!ss || room.players.length < 2) return;
    room.phase = 'finished';
    ss.endsAt = null;
    const [p1, p2] = room.players;
    const s1 = ss.scores[p1.id] || 0;
    const s2 = ss.scores[p2.id] || 0;
    if (s1 > s2) {
      ss.winnerId = p1.id;
      this._awardWinner(room, p1, p2, `${p1.name} won Word Scramble (${s1}-${s2})! +50 coins`);
    } else if (s2 > s1) {
      ss.winnerId = p2.id;
      this._awardWinner(room, p2, p1, `${p2.name} won Word Scramble (${s2}-${s1})! +50 coins`);
    } else {
      ss.winnerId = 'DRAW';
      this._pushChat(room, this._sysMessage(`Word Scramble tie (${s1}-${s2})!`));
    }
    room.updatedAt = Date.now();
    this._emitRoom(room);
  }

  // --- Tic-Tac-Toe ---
  makeMove(clientId, index) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'tic_tac_toe') return { ok: false, error: 'Not a Tic-Tac-Toe round.' };
    if (room.phase !== 'playing') return { ok: false, error: 'No active game right now.' };
    if (!Number.isInteger(index) || index < 0 || index > 8) return { ok: false, error: 'Invalid board cell.' };
    if (room.game.turn !== player.symbol) return { ok: false, error: 'Wait for your turn!' };
    if (room.game.board[index] !== null) return { ok: false, error: 'Cell is already taken.' };

    return this._applyMove(room, player, index, false);
  }

  // --- Draw & Guess ---
  addDrawStroke(clientId, stroke) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'draw_guess' || room.phase !== 'playing' || !room.drawState) {
      return { ok: false, error: 'Not in an active drawing round.' };
    }
    if (room.drawState.drawerId !== clientId) {
      return { ok: false, error: 'Only the drawer can draw.' };
    }
    if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) {
      return { ok: false, error: 'Invalid stroke.' };
    }
    if (room.drawState.strokes.length >= MAX_DRAW_STROKES) {
      return { ok: false, error: 'Canvas stroke limit reached.' };
    }

    const cleanStroke = {
      color: Number.isFinite(stroke.color) ? stroke.color : 0xFFFFFFFF,
      width: Math.max(1.5, Math.min(24, Number(stroke.width) || 5)),
      points: stroke.points.slice(0, 180).map((pt) => ({
        x: Math.max(0, Math.min(1, Number(pt.x) || 0)),
        y: Math.max(0, Math.min(1, Number(pt.y) || 0)),
      })),
    };
    room.drawState.strokes.push(cleanStroke);
    room.updatedAt = Date.now();
    this._broadcastRaw(room, { type: 'draw_stroke', stroke: cleanStroke });
    return { ok: true };
  }

  clearDrawCanvas(clientId) {
    const { room } = this._getPlayerContext(clientId);
    if (!room || room.gameType !== 'draw_guess' || !room.drawState) {
      return { ok: false, error: 'Not in a drawing round.' };
    }
    if (room.drawState.drawerId !== clientId) {
      return { ok: false, error: 'Only the drawer can clear.' };
    }
    room.drawState.strokes = [];
    this._broadcastRaw(room, { type: 'draw_clear' });
    return { ok: true };
  }

  undoDrawStroke(clientId) {
    const { room } = this._getPlayerContext(clientId);
    if (!room || room.gameType !== 'draw_guess' || !room.drawState) {
      return { ok: false, error: 'Not in a drawing round.' };
    }
    if (room.drawState.drawerId !== clientId) {
      return { ok: false, error: 'Only the drawer can undo.' };
    }
    room.drawState.strokes.pop();
    this._broadcastRaw(room, { type: 'draw_undo' });
    return { ok: true };
  }

  // --- Rock Paper Scissors ---
  makeRpsPick(clientId, rawPick) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'rps' || room.phase !== 'playing' || !room.rpsState) {
      return { ok: false, error: 'Not in an active RPS round.' };
    }
    const pick = String(rawPick || '').toLowerCase();
    if (!ALLOWED_RPS.has(pick)) return { ok: false, error: 'Pick rock, paper, or scissors.' };
    if (room.rpsState.picks[clientId]) return { ok: false, error: 'You already locked your pick.' };

    room.rpsState.picks[clientId] = pick;
    room.updatedAt = Date.now();

    if (Object.keys(room.rpsState.picks).length >= 2) {
      this._resolveRpsRound(room);
    } else {
      this._emitRoom(room);
    }
    return { ok: true };
  }

  _resolveRpsRound(room) {
    this._clearTimers(room.code);
    const rs = room.rpsState;
    if (!rs || room.players.length < 2) return;
    const [p1, p2] = room.players;
    const p1Pick = rs.picks[p1.id] || 'rock';
    const p2Pick = rs.picks[p2.id] || 'rock';
    const outcome = rpsWinner(p1Pick, p2Pick);

    let winnerId = null;
    if (outcome === 'P1') {
      rs.scores[p1.id] = (rs.scores[p1.id] || 0) + 1;
      winnerId = p1.id;
    } else if (outcome === 'P2') {
      rs.scores[p2.id] = (rs.scores[p2.id] || 0) + 1;
      winnerId = p2.id;
    }

    rs.lastRound = {
      roundNum: rs.roundNum,
      picks: { [p1.id]: p1Pick, [p2.id]: p2Pick },
      winnerId,
    };
    rs.history.push(rs.lastRound);

    const p1Wins = rs.scores[p1.id] || 0;
    const p2Wins = rs.scores[p2.id] || 0;

    if (p1Wins >= rs.targetWins || p2Wins >= rs.targetWins || rs.roundNum >= 5) {
      room.phase = 'finished';
      rs.endsAt = null;
      rs.picks = {};
      if (p1Wins > p2Wins) {
        rs.winnerId = p1.id;
        this._awardWinner(room, p1, p2, `RPS Champion: ${p1.name}! (${p1Wins}-${p2Wins}) +50 coins`);
      } else if (p2Wins > p1Wins) {
        rs.winnerId = p2.id;
        this._awardWinner(room, p2, p1, `RPS Champion: ${p2.name}! (${p2Wins}-${p1Wins}) +50 coins`);
      } else {
        rs.winnerId = 'DRAW';
        this._pushChat(room, this._sysMessage(`RPS ended in a tie (${p1Wins}-${p2Wins})!`));
      }
    } else {
      rs.roundNum += 1;
      rs.picks = {};
      rs.endsAt = this.rpsRoundDurationMs > 0 ? Date.now() + this.rpsRoundDurationMs : null;
      this._scheduleRpsTimer(room);
    }

    room.updatedAt = Date.now();
    this._emitRoom(room);
  }

  _scheduleRpsTimer(room) {
    this._schedulePhaseTimer(room, this.rpsRoundDurationMs, () => {
      if (room.phase !== 'playing' || !room.rpsState) return;
      const choices = ['rock', 'paper', 'scissors'];
      for (const p of room.players) {
        if (!room.rpsState.picks[p.id]) {
          room.rpsState.picks[p.id] = choices[crypto.randomInt(0, choices.length)];
        }
      }
      this._resolveRpsRound(room);
    });
  }

  // --- Quiz / Trivia ---
  submitQuizAnswer(clientId, answerIndex) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'quiz' || room.phase !== 'playing' || !room.quizState) {
      return { ok: false, error: 'Not in an active quiz round.' };
    }
    const qs = room.quizState;
    if (qs.revealed) return { ok: false, error: 'Question already answered.' };
    if (qs.answers[clientId] !== undefined) return { ok: false, error: 'You already answered.' };
    const idx = Number(answerIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx > 3) return { ok: false, error: 'Invalid option.' };

    qs.answers[clientId] = idx;
    const current = qs.questions[qs.index];
    if (idx === current.answer) {
      if (!qs.firstCorrectId) {
        qs.firstCorrectId = clientId;
        qs.scores[clientId] = (qs.scores[clientId] || 0) + 2;
      } else {
        qs.scores[clientId] = (qs.scores[clientId] || 0) + 1;
      }
    }

    if (Object.keys(qs.answers).length >= 2) {
      this._revealQuizQuestion(room);
    } else {
      room.updatedAt = Date.now();
      this._emitRoom(room);
    }
    return { ok: true };
  }

  _revealQuizQuestion(room) {
    this._clearTimers(room.code);
    const qs = room.quizState;
    if (!qs) return;
    qs.revealed = true;
    qs.endsAt = null;
    room.updatedAt = Date.now();
    this._emitRoom(room);

    this._schedulePhaseTimer(room, this.quizRevealMs, () => {
      if (!room.quizState || room.phase !== 'playing') return;
      if (qs.index + 1 >= qs.questions.length) {
        this._finishQuiz(room);
      } else {
        qs.index += 1;
        qs.answers = {};
        qs.revealed = false;
        qs.firstCorrectId = null;
        qs.endsAt = this.quizQuestionMs > 0 ? Date.now() + this.quizQuestionMs : null;
        this._scheduleQuizTimer(room);
        room.updatedAt = Date.now();
        this._emitRoom(room);
      }
    });
  }

  _scheduleQuizTimer(room) {
    this._schedulePhaseTimer(room, this.quizQuestionMs, () => {
      if (room.phase !== 'playing' || !room.quizState || room.quizState.revealed) return;
      this._revealQuizQuestion(room);
    });
  }

  _finishQuiz(room) {
    const qs = room.quizState;
    if (!qs || room.players.length < 2) return;
    room.phase = 'finished';
    qs.endsAt = null;
    const [p1, p2] = room.players;
    const s1 = qs.scores[p1.id] || 0;
    const s2 = qs.scores[p2.id] || 0;
    if (s1 > s2) {
      qs.winnerId = p1.id;
      this._awardWinner(room, p1, p2, `${p1.name} won Trivia (${s1}-${s2})! +50 coins`);
    } else if (s2 > s1) {
      qs.winnerId = p2.id;
      this._awardWinner(room, p2, p1, `${p2.name} won Trivia (${s2}-${s1})! +50 coins`);
    } else {
      qs.winnerId = 'DRAW';
      this._pushChat(room, this._sysMessage(`Trivia ended in a tie (${s1}-${s2})!`));
    }
    room.updatedAt = Date.now();
    this._emitRoom(room);
  }

  // --- Candy Match (2-Minute Live Score Battle) ---
  updateCandyScore(clientId, rawScore, rawCombo = 0) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.gameType !== 'candy_match' || room.phase !== 'playing' || !room.candyState) {
      return { ok: false, error: 'Not in an active Candy Match battle.' };
    }
    const prev = room.candyState.scores[clientId] || 0;
    const next = Math.max(prev, Math.min(prev + 2500, Math.floor(Number(rawScore) || 0)));
    room.candyState.scores[clientId] = next;
    room.candyState.combos[clientId] = Math.max(0, Math.min(20, Math.floor(Number(rawCombo) || 0)));
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, score: next };
  }

  _finishCandyMatch(room) {
    this._clearTimers(room.code);
    const cs = room.candyState;
    if (!cs || room.phase !== 'playing') return;
    room.phase = 'finished';
    cs.endsAt = null;
    if (room.players.length >= 2) {
      const [p1, p2] = room.players;
      const s1 = cs.scores[p1.id] || 0;
      const s2 = cs.scores[p2.id] || 0;
      if (s1 > s2) {
        cs.winnerId = p1.id;
        this._awardWinner(room, p1, p2, `Candy Match Winner: ${p1.name} (${s1} vs ${s2})! +50 coins`);
      } else if (s2 > s1) {
        cs.winnerId = p2.id;
        this._awardWinner(room, p2, p1, `Candy Match Winner: ${p2.name} (${s2} vs ${s1})! +50 coins`);
      } else {
        cs.winnerId = 'DRAW';
        this._pushChat(room, this._sysMessage(`Candy Match tie! Both scored ${s1}!`));
      }
    }
    room.updatedAt = Date.now();
    this._emitRoom(room);
  }

  // --- Shared Room Actions ---
  requestRematch(clientId) {
    const { room, player } = this._getPlayerContext(clientId);
    if (!room || !player) return { ok: false, error: 'Not a seated player.' };
    if (room.phase !== 'finished') return { ok: false, error: 'Game has not finished yet.' };
    if (room.players.length < 2) return { ok: false, error: 'Waiting for opponent.' };

    room.rematchVotes.add(clientId);
    if (room.rematchVotes.size >= 2) {
      this._beginRound(room);
      return { ok: true, room: this.serializeRoom(room, clientId) };
    }

    this._pushChat(room, this._sysMessage(`${player.name} wants a rematch!`));
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, clientId) };
  }

  sendChat(clientId, rawText) {
    const room = this._getRoomByClient(clientId);
    if (!room) return { ok: false, error: 'Not in a room.' };
    const sender = this._findMember(room, clientId);
    if (!sender) return { ok: false, error: 'Member not found.' };

    const text = String(rawText || '').trim().slice(0, 140);
    if (!text) return { ok: false, error: 'Message cannot be empty.' };

    // Auto-check Draw & Guess secret word!
    if (
      room.gameType === 'draw_guess' &&
      room.phase === 'playing' &&
      room.drawState &&
      sender.id !== room.drawState.drawerId &&
      !sender.isSpectator
    ) {
      const normalizedGuess = text.toLowerCase().replace(/\s+/g, ' ');
      const normalizedWord = room.drawState.word.toLowerCase().replace(/\s+/g, ' ');
      if (normalizedGuess === normalizedWord) {
        this._clearTimers(room.code);
        room.phase = 'finished';
        room.drawState.endsAt = null;
        room.drawState.guessedById = sender.id;
        room.drawState.guessedByName = sender.name;
        room.drawState.winnerId = sender.id;
        const drawer = room.players.find((p) => p.id === room.drawState.drawerId);
        this._awardWinner(
          room,
          sender,
          drawer || null,
          `🎉 ${sender.name} guessed "${room.drawState.word}"! +50 coins`
        );
        room.updatedAt = Date.now();
        this._emitRoom(room);
        return { ok: true, guessed: true };
      }
    }

    // Auto-check Word Scramble guess sent in chat!
    if (
      room.gameType === 'word_scramble' &&
      room.phase === 'playing' &&
      room.scrambleState &&
      !room.scrambleState.revealed &&
      !sender.isSpectator
    ) {
      const check = this.submitScrambleGuess(clientId, text);
      if (check.ok && check.correct) {
        return { ok: true, guessed: true };
      }
    }

    const message = {
      id: crypto.randomUUID(),
      type: 'chat',
      senderId: clientId,
      senderName: sender.name,
      avatarId: sender.avatarId,
      text,
      timestamp: Date.now(),
    };
    this._pushChat(room, message);
    room.updatedAt = Date.now();
    this._emitRoom(room, { type: 'chat', message });
    return { ok: true, message };
  }

  sendReaction(clientId, rawEmoji) {
    const room = this._getRoomByClient(clientId);
    if (!room) return { ok: false, error: 'Not in a room.' };
    const sender = this._findMember(room, clientId);
    if (!sender) return { ok: false, error: 'Member not found.' };

    const emoji = String(rawEmoji || '').trim();
    if (!ALLOWED_EMOJIS.has(emoji)) return { ok: false, error: 'Unsupported reaction.' };

    const burst = {
      id: crypto.randomUUID(),
      senderId: clientId,
      senderName: sender.name,
      emoji,
      timestamp: Date.now(),
    };
    this._broadcastRaw(room, { type: 'reaction', reaction: burst });
    return { ok: true, reaction: burst };
  }

  announceGift(fromId, toId, giftInfo) {
    const room = this._getRoomByClient(fromId);
    if (!room) return { ok: false, error: 'Not in a room.' };
    const sender = this._findMember(room, fromId);
    const recipient = this._findMember(room, toId);
    if (!sender || !recipient) {
      return { ok: false, error: 'Recipient is not in this room.' };
    }
    if (sender.id === recipient.id) {
      return { ok: false, error: 'Pick another player to send a gift!' };
    }
    const gift = {
      id: crypto.randomUUID(),
      giftId: giftInfo.id,
      name: giftInfo.name,
      emoji: giftInfo.emoji,
      cost: giftInfo.cost,
      fromId: sender.id,
      fromName: sender.name,
      toId: recipient.id,
      toName: recipient.name,
      timestamp: Date.now(),
    };
    this._pushChat(
      room,
      this._sysMessage(`🎁 ${sender.name} sent ${gift.emoji} ${gift.name} to ${recipient.name}! (+${gift.cost} coins)`)
    );
    room.updatedAt = Date.now();
    this._emitRoom(room);
    this._broadcastRaw(room, { type: 'gift', gift });
    return { ok: true, gift };
  }

  toggleMic(clientId, explicitState) {
    const room = this._getRoomByClient(clientId);
    if (!room) return { ok: false, error: 'Not in a room.' };
    const member = this._findMember(room, clientId);
    if (!member) return { ok: false, error: 'Member not found.' };

    member.micOn = typeof explicitState === 'boolean' ? explicitState : !member.micOn;
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, micOn: member.micOn };
  }

  areInSameRoom(clientA, clientB) {
    const codeA = this.clientToRoom.get(clientA);
    const codeB = this.clientToRoom.get(clientB);
    return Boolean(codeA && codeA === codeB);
  }

  getUserRoomInfo(clientId) {
    const code = this.clientToRoom.get(clientId);
    if (!code) return null;
    const room = this.rooms.get(code);
    if (!room) return null;
    return { code: room.code, gameType: room.gameType, phase: room.phase };
  }

  updateProfile(clientId, profile) {
    const room = this._getRoomByClient(clientId);
    if (!room) return { ok: true };
    const member = this._findMember(room, clientId);
    if (!member) return { ok: true };

    if (profile?.name) member.name = sanitizeName(profile.name);
    if (profile?.avatarId !== undefined) member.avatarId = sanitizeAvatar(profile.avatarId);
    if (profile?.equippedFrame !== undefined) member.equippedFrame = String(profile.equippedFrame || 'none');
    if (profile?.isVip !== undefined) member.isVip = Boolean(profile.isVip);
    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true };
  }

  handleDisconnect(clientId) {
    this.removeFromQueue(clientId);
    const code = this.clientToRoom.get(clientId);
    if (!code) return;
    const room = this.rooms.get(code);
    if (!room) {
      this.clientToRoom.delete(clientId);
      return;
    }

    const member = this._findMember(room, clientId);
    if (!member) return;
    member.connected = false;
    member.micOn = false;
    room.updatedAt = Date.now();
    this._emitRoom(room);

    const key = `${code}:${clientId}`;
    this._clearDisconnectTimer(code, clientId);
    const timer = setTimeout(() => {
      this.disconnectTimers.delete(key);
      const liveRoom = this.rooms.get(code);
      if (!liveRoom) return;
      const liveMember = this._findMember(liveRoom, clientId);
      if (liveMember && !liveMember.connected) {
        this.leaveCurrentRoom(clientId);
      }
    }, this.reconnectGraceMs);
    if (timer.unref) timer.unref();
    this.disconnectTimers.set(key, timer);
  }

  leaveCurrentRoom(clientId) {
    const code = this.clientToRoom.get(clientId);
    if (!code) return { ok: true };
    this._clearDisconnectTimer(code, clientId);
    this.clientToRoom.delete(clientId);

    const room = this.rooms.get(code);
    if (!room) return { ok: true };

    const playerIdx = room.players.findIndex((p) => p.id === clientId);
    if (playerIdx !== -1) {
      const [removed] = room.players.splice(playerIdx, 1);
      room.rematchVotes.delete(clientId);
      this._pushChat(room, this._sysMessage(`${removed.name} left the room.`));

      if (room.phase === 'playing') {
        this._clearTimers(code);
        if (room.players.length === 1) {
          room.phase = 'lobby';
          room.game = this._freshGame('X');
        }
      }

      if (room.players.length === 0) {
        if (room.spectators.length > 0) {
          const promoted = room.spectators.shift();
          promoted.isSpectator = false;
          promoted.isHost = true;
          promoted.symbol = 'X';
          promoted.ready = true;
          room.players.push(promoted);
          room.hostId = promoted.id;
        } else {
          this._clearTimers(code);
          this.rooms.delete(code);
          return { ok: true };
        }
      } else if (room.hostId === clientId) {
        room.hostId = room.players[0].id;
        room.players[0].isHost = true;
      }
    } else {
      const specIdx = room.spectators.findIndex((s) => s.id === clientId);
      if (specIdx !== -1) {
        const [removed] = room.spectators.splice(specIdx, 1);
        this._pushChat(room, this._sysMessage(`${removed.name} stopped watching.`));
      }
    }

    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true };
  }

  getPublicRooms() {
    return Array.from(this.rooms.values())
      .filter((r) => r.isPublic && (r.players.length < 2 || r.spectators.length < MAX_SPECTATORS))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12)
      .map((r) => ({
        code: r.code,
        title: r.title,
        gameType: r.gameType,
        phase: r.phase,
        playerCount: r.players.length,
        spectatorCount: r.spectators.length,
        hostName: r.players[0]?.name || 'Host',
        hostAvatarId: r.players[0]?.avatarId ?? 0,
      }));
  }

  getStats() {
    let onlinePlayers = 0;
    for (const r of this.rooms.values()) {
      onlinePlayers += r.players.filter((p) => p.connected).length;
      onlinePlayers += r.spectators.filter((s) => s.connected).length;
    }
    return {
      rooms: this.rooms.size,
      publicRooms: this.getPublicRooms().length,
      onlinePlayers,
    };
  }

  serializeRoom(room, viewerId = null) {
    let drawState = null;
    if (room.drawState) {
      const revealWord = room.phase === 'finished' || viewerId === room.drawState.drawerId;
      drawState = {
        drawerId: room.drawState.drawerId,
        category: room.drawState.category,
        hint: room.drawState.hint,
        word: revealWord ? room.drawState.word : null,
        wordLength: room.drawState.word.replace(/\s+/g, '').length,
        strokes: room.drawState.strokes,
        endsAt: room.drawState.endsAt,
        durationMs: room.drawState.durationMs,
        guessedById: room.drawState.guessedById,
        guessedByName: room.drawState.guessedByName,
        winnerId: room.drawState.winnerId,
      };
    }

    let rpsState = null;
    if (room.rpsState) {
      const lockedIds = Object.keys(room.rpsState.picks);
      rpsState = {
        targetWins: room.rpsState.targetWins,
        roundNum: room.rpsState.roundNum,
        scores: { ...room.rpsState.scores },
        lockedIds,
        myPick: viewerId ? (room.rpsState.picks[viewerId] || null) : null,
        lastRound: room.rpsState.lastRound,
        endsAt: room.rpsState.endsAt,
        durationMs: room.rpsState.durationMs,
        winnerId: room.rpsState.winnerId,
        history: room.rpsState.history.slice(-5),
      };
    }

    let quizState = null;
    if (room.quizState) {
      const q = room.quizState.questions[room.quizState.index];
      quizState = {
        index: room.quizState.index,
        total: room.quizState.questions.length,
        question: q ? q.q : '',
        options: q ? q.options : [],
        answer: (room.quizState.revealed || room.phase === 'finished') && q ? q.answer : null,
        scores: { ...room.quizState.scores },
        answeredIds: Object.keys(room.quizState.answers),
        myAnswer: viewerId && room.quizState.answers[viewerId] !== undefined
          ? room.quizState.answers[viewerId]
          : null,
        revealed: room.quizState.revealed,
        firstCorrectId: room.quizState.firstCorrectId,
        endsAt: room.quizState.endsAt,
        durationMs: room.quizState.durationMs,
        winnerId: room.quizState.winnerId,
      };
    }

    let candyState = null;
    if (room.candyState) {
      candyState = {
        scores: { ...room.candyState.scores },
        combos: { ...room.candyState.combos },
        endsAt: room.candyState.endsAt,
        durationMs: room.candyState.durationMs,
        winnerId: room.candyState.winnerId,
      };
    }

    let connect4State = null;
    if (room.connect4State) {
      connect4State = {
        board: [...room.connect4State.board],
        turn: room.connect4State.turn,
        winner: room.connect4State.winner,
        winLine: room.connect4State.winLine ? [...room.connect4State.winLine] : null,
        lastMoveIndex: room.connect4State.lastMoveIndex,
        turnEndsAt: room.connect4State.turnEndsAt,
        durationMs: room.connect4State.durationMs,
      };
    }

    let scrambleState = null;
    if (room.scrambleState) {
      const w = room.scrambleState.words[room.scrambleState.index];
      scrambleState = {
        index: room.scrambleState.index,
        total: room.scrambleState.words.length,
        scrambled: w ? w.scrambled : '',
        category: w ? w.category : 'Word',
        wordLength: w ? w.word.length : 0,
        answer: (room.scrambleState.revealed || room.phase === 'finished') && w
          ? w.word.toUpperCase()
          : null,
        scores: { ...room.scrambleState.scores },
        revealed: room.scrambleState.revealed,
        solvedById: room.scrambleState.solvedById,
        solvedByName: room.scrambleState.solvedByName,
        endsAt: room.scrambleState.endsAt,
        durationMs: room.scrambleState.durationMs,
        winnerId: room.scrambleState.winnerId,
      };
    }

    let carromState = null;
    if (room.carromState) {
      carromState = {
        coins: room.carromState.coins.map((c) => ({ ...c })),
        turn: room.carromState.turn,
        scores: { ...room.carromState.scores },
        seq: room.carromState.seq,
        lastShot: room.carromState.lastShot ? { ...room.carromState.lastShot } : null,
        lastSummary: room.carromState.lastSummary,
        winner: room.carromState.winner,
        turnEndsAt: room.carromState.turnEndsAt,
        durationMs: room.carromState.durationMs,
      };
    }

    return {
      code: room.code,
      title: room.title,
      gameType: room.gameType,
      isPublic: room.isPublic,
      hostId: room.hostId,
      phase: room.phase,
      round: room.round,
      players: room.players.map((p) => ({ ...p })),
      spectators: room.spectators.map((s) => ({ ...s })),
      chat: room.chat.slice(-MAX_CHAT_HISTORY),
      game: {
        board: [...room.game.board],
        turn: room.game.turn,
        winner: room.game.winner,
        winLine: room.game.winLine ? [...room.game.winLine] : null,
        lastMoveIndex: room.game.lastMoveIndex,
        turnEndsAt: room.game.turnEndsAt,
        turnDurationMs: this.turnDurationMs,
        timedOutSymbol: room.game.timedOutSymbol,
      },
      drawState,
      rpsState,
      quizState,
      candyState,
      connect4State,
      scrambleState,
      carromState,
      rematchVotes: Array.from(room.rematchVotes),
    };
  }

  dispose() {
    for (const t of this.turnTimers.values()) clearTimeout(t);
    for (const t of this.phaseTimers.values()) clearTimeout(t);
    for (const t of this.disconnectTimers.values()) clearTimeout(t);
    this.turnTimers.clear();
    this.phaseTimers.clear();
    this.disconnectTimers.clear();
  }

  _awardWinner(room, winnerPlayer, loserPlayer, chatMsg) {
    if (winnerPlayer) {
      winnerPlayer.score += 1;
      winnerPlayer.streak += 1;
      winnerPlayer.coinsEarned += 50;
    }
    if (loserPlayer) {
      loserPlayer.streak = 0;
    }
    if (chatMsg) this._pushChat(room, this._sysMessage(chatMsg));
    this.onMatchFinished({
      roomCode: room.code,
      winnerId: winnerPlayer?.id || null,
      loserId: loserPlayer?.id || null,
      coins: 50,
    });
  }

  _applyMove(room, player, index, autoPlayed) {
    room.game.board[index] = player.symbol;
    room.game.lastMoveIndex = index;
    room.game.timedOutSymbol = autoPlayed ? player.symbol : null;

    const { winner, winLine } = checkWinner(room.game.board);
    if (winner) {
      this._clearTurnTimer(room.code);
      room.phase = 'finished';
      room.game.winner = winner;
      room.game.winLine = winLine;
      room.game.turnEndsAt = null;
      if (winner === 'DRAW') {
        this._pushChat(room, this._sysMessage("It's a draw! Rematch?"));
      } else {
        const winnerPlayer = room.players.find((p) => p.symbol === winner);
        const loserPlayer = room.players.find((p) => p.symbol !== winner);
        this._awardWinner(
          room,
          winnerPlayer,
          loserPlayer,
          `${winnerPlayer?.name || winner} (${winner}) won the round! +50 coins`
        );
      }
    } else {
      room.game.turn = room.game.turn === 'X' ? 'O' : 'X';
      room.game.turnEndsAt = this.turnDurationMs > 0 ? Date.now() + this.turnDurationMs : null;
      this._scheduleTurnTimer(room);
    }

    room.updatedAt = Date.now();
    this._emitRoom(room);
    return { ok: true, room: this.serializeRoom(room, player.id) };
  }

  _scheduleTurnTimer(room) {
    this._clearTurnTimer(room.code);
    if (room.phase !== 'playing' || this.turnDurationMs <= 0) return;

    const timer = setTimeout(() => {
      const liveRoom = this.rooms.get(room.code);
      if (!liveRoom || liveRoom.phase !== 'playing') return;
      const activePlayer = liveRoom.players.find((p) => p.symbol === liveRoom.game.turn);
      const empties = [];
      for (let i = 0; i < 9; i++) {
        if (liveRoom.game.board[i] === null) empties.push(i);
      }
      if (!activePlayer || empties.length === 0) return;
      const pick = empties[crypto.randomInt(0, empties.length)];
      this._pushChat(liveRoom, this._sysMessage(`Time up! Auto-played for ${activePlayer.name}.`));
      this._applyMove(liveRoom, activePlayer, pick, true);
    }, this.turnDurationMs);
    if (timer.unref) timer.unref();
    this.turnTimers.set(room.code, timer);
  }

  _schedulePhaseTimer(room, durationMs, fn) {
    this._clearPhaseTimer(room.code);
    if (!durationMs || durationMs <= 0) return;
    const timer = setTimeout(() => {
      this.phaseTimers.delete(room.code);
      const live = this.rooms.get(room.code);
      if (live) fn();
    }, durationMs);
    if (timer.unref) timer.unref();
    this.phaseTimers.set(room.code, timer);
  }

  _clearTimers(code) {
    this._clearTurnTimer(code);
    this._clearPhaseTimer(code);
  }

  _clearTurnTimer(code) {
    const existing = this.turnTimers.get(code);
    if (existing) {
      clearTimeout(existing);
      this.turnTimers.delete(code);
    }
  }

  _clearPhaseTimer(code) {
    const existing = this.phaseTimers.get(code);
    if (existing) {
      clearTimeout(existing);
      this.phaseTimers.delete(code);
    }
  }

  _clearDisconnectTimer(code, clientId) {
    const key = `${code}:${clientId}`;
    const existing = this.disconnectTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.disconnectTimers.delete(key);
    }
  }

  _gameLabel(gameType) {
    switch (gameType) {
      case 'draw_guess': return 'Draw & Guess';
      case 'rps': return 'Rock Paper Scissors';
      case 'quiz': return 'Trivia Race';
      case 'candy_match': return 'Candy Match (2-Min)';
      case 'connect4': return 'Connect 4';
      case 'word_scramble': return 'Word Scramble';
      case 'carrom': return 'Carrom Board';
      default: return 'Tic-Tac-Toe';
    }
  }

  _freshGame(firstTurn = 'X') {
    return {
      board: Array(9).fill(null),
      turn: firstTurn,
      winner: null,
      winLine: null,
      lastMoveIndex: null,
      turnEndsAt: null,
      turnDurationMs: this.turnDurationMs,
      timedOutSymbol: null,
    };
  }

  _buildMember(clientId, profile, flags) {
    return {
      id: clientId,
      name: sanitizeName(profile?.name),
      avatarId: sanitizeAvatar(profile?.avatarId),
      equippedFrame: String(profile?.equippedFrame || 'none'),
      isVip: Boolean(profile?.isVip),
      symbol: flags.symbol,
      isHost: flags.isHost,
      isSpectator: flags.isSpectator,
      ready: flags.ready,
      connected: true,
      micOn: false,
      score: 0,
      streak: 0,
      coinsEarned: 0,
    };
  }

  _sysMessage(text) {
    return {
      id: crypto.randomUUID(),
      type: 'system',
      senderId: 'system',
      senderName: 'Milo',
      avatarId: -1,
      text,
      timestamp: Date.now(),
    };
  }

  _pushChat(room, msg) {
    room.chat.push(msg);
    if (room.chat.length > MAX_CHAT_HISTORY) {
      room.chat.splice(0, room.chat.length - MAX_CHAT_HISTORY);
    }
  }

  _findMember(room, clientId) {
    return (
      room.players.find((p) => p.id === clientId) ||
      room.spectators.find((s) => s.id === clientId) ||
      null
    );
  }

  _getRoomByClient(clientId) {
    const code = this.clientToRoom.get(clientId);
    return code ? this.rooms.get(code) || null : null;
  }

  _getPlayerContext(clientId) {
    const room = this._getRoomByClient(clientId);
    if (!room) return { room: null, player: null };
    const player = room.players.find((p) => p.id === clientId) || null;
    return { room, player };
  }

  _broadcastRaw(room, payload) {
    this.onBroadcast(room.code, payload);
  }

  _emitRoom(room, extra) {
    if (this.onSendToClient) {
      const memberIds = [
        ...room.players.map((p) => p.id),
        ...room.spectators.map((s) => s.id),
      ];
      for (const id of memberIds) {
        this.onSendToClient(id, {
          type: 'room_state',
          room: this.serializeRoom(room, id),
          ...(extra ? { event: extra } : {}),
        });
      }
      this.onBroadcast(room.code, { type: '_public_sync' });
      return;
    }

    const payload = {
      type: 'room_state',
      room: this.serializeRoom(room),
      ...(extra ? { event: extra } : {}),
    };
    this.onBroadcast(room.code, payload);
  }
}

module.exports = { RoomManager, checkWinner, sanitizeName };
