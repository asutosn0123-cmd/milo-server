const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomManager, checkWinner } = require('../roomManager');

test('checkWinner detects rows, diagonals, draws, and ongoing games', () => {
  assert.deepEqual(
    checkWinner(['X', 'X', 'X', null, 'O', 'O', null, null, null]),
    { winner: 'X', winLine: [0, 1, 2] }
  );
  assert.deepEqual(
    checkWinner(['O', 'X', null, 'X', 'O', null, null, null, 'O']),
    { winner: 'O', winLine: [0, 4, 8] }
  );
  assert.deepEqual(
    checkWinner(['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X']),
    { winner: 'DRAW', winLine: null }
  );
  assert.deepEqual(
    checkWinner(['X', null, null, null, 'O', null, null, null, null]),
    { winner: null, winLine: null }
  );
});

test('room lifecycle: create, join, start, play to win, and rematch', () => {
  const events = [];
  const manager = new RoomManager({
    turnDurationMs: 0,
    onBroadcast: (code, payload) => events.push({ code, payload }),
  });

  const c1 = manager.createRoom('p1', { name: 'Aarav', avatarId: 1 }, { isPublic: true });
  assert.equal(c1.ok, true);
  assert.equal(c1.room.code.length, 6);
  assert.equal(c1.room.players.length, 1);

  const j2 = manager.joinRoom('p2', { name: 'Diya', avatarId: 3 }, c1.room.code.toLowerCase());
  assert.equal(j2.ok, true);
  assert.equal(j2.room.players.length, 2);
  assert.equal(j2.room.players[1].symbol, 'O');

  // Spectator joins 3rd slot
  const j3 = manager.joinRoom('p3', { name: 'Rohan', avatarId: 4 }, c1.room.code);
  assert.equal(j3.ok, true);
  assert.equal(j3.room.spectators.length, 1);

  // Non-host cannot start
  const badStart = manager.startGame('p2');
  assert.equal(badStart.ok, false);

  // Host starts game
  const started = manager.startGame('p1');
  assert.equal(started.ok, true);
  assert.equal(started.room.phase, 'playing');
  assert.equal(started.room.round, 1);

  // Wrong turn rejected
  assert.equal(manager.makeMove('p2', 0).ok, false);

  // Play X winning sequence: 0, 1, 2
  assert.equal(manager.makeMove('p1', 0).ok, true);
  assert.equal(manager.makeMove('p2', 3).ok, true);
  assert.equal(manager.makeMove('p1', 1).ok, true);
  assert.equal(manager.makeMove('p2', 4).ok, true);
  const win = manager.makeMove('p1', 2);
  assert.equal(win.ok, true);
  assert.equal(win.room.phase, 'finished');
  assert.equal(win.room.game.winner, 'X');
  assert.deepEqual(win.room.game.winLine, [0, 1, 2]);
  assert.equal(win.room.players[0].score, 1);
  assert.equal(win.room.players[0].coinsEarned, 50);

  // Rematch requires both players
  const r1 = manager.requestRematch('p1');
  assert.equal(r1.room.phase, 'finished');
  const r2 = manager.requestRematch('p2');
  assert.equal(r2.room.phase, 'playing');
  assert.equal(r2.room.round, 2);
  assert.equal(r2.room.game.turn, 'O'); // alternates starter

  // Reactions and chat work
  assert.equal(manager.sendChat('p1', 'GG!').ok, true);
  assert.equal(manager.sendReaction('p2', '🔥').ok, true);
  assert.equal(manager.sendReaction('p2', 'BAD_EMOJI').ok, false);

  manager.dispose();
});

test('quickMatch pairs open room players and swapSides swaps X/O', () => {
  const manager = new RoomManager({ turnDurationMs: 0 });
  const a = manager.quickMatch('a1', { name: 'Maya', avatarId: 2 });
  assert.equal(a.ok, true);
  const b = manager.quickMatch('b2', { name: 'Kabir', avatarId: 5 });
  assert.equal(b.ok, true);
  assert.equal(b.room.code, a.room.code);
  assert.equal(b.room.players.length, 2);

  const swapped = manager.swapSides('a1');
  assert.equal(swapped.ok, true);
  assert.equal(swapped.room.players[0].symbol, 'O');
  assert.equal(swapped.room.players[1].symbol, 'X');

  manager.dispose();
});

test('auto-play timeout advances stalled game', async () => {
  const manager = new RoomManager({ turnDurationMs: 60 });
  const c = manager.createRoom('x1', { name: 'Fast', avatarId: 0 });
  manager.joinRoom('o1', { name: 'Slow', avatarId: 1 }, c.room.code);
  manager.startGame('x1');

  await new Promise((resolve) => setTimeout(resolve, 140));
  const room = manager.rooms.get(c.room.code);
  const filledCount = room.game.board.filter((v) => v !== null).length;
  assert.ok(filledCount >= 1);
  manager.dispose();
});
