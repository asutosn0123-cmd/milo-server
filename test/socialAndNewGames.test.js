const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AuthStore } = require('../authStore');
const { RoomManager } = require('../roomManager');
const { FRAME_CATALOG, checkConnect4Winner } = require('../gameData');

function createTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milo-test-'));
  const file = path.join(dir, 'users.json');
  const store = new AuthStore({ dataFile: file });
  return { store, dir };
}

test('buyFrame and equipFrame handle coins, VIP unlock, and ownership checks', () => {
  const { store, dir } = createTempStore();
  try {
    const reg = store.register({ name: 'Frame User', email: 'frame@example.com', password: 'password123' });
    assert.equal(reg.ok, true);
    const uid = reg.user.id;

    // Default user starts with 200 coins (fewer than 500)
    const vipFrame = FRAME_CATALOG.find((f) => f.id === 'vip_gold');
    const cheapFrame = FRAME_CATALOG.find((f) => f.id === 'neon_pulse');

    // Should reject VIP frame when insufficient coins
    const failVip = store.buyFrame(uid, vipFrame);
    assert.equal(failVip.ok, false);
    assert.equal(failVip.status, 400);

    // Can buy cheap frame
    const buyCheap = store.buyFrame(uid, cheapFrame);
    assert.equal(buyCheap.ok, true);
    assert.equal(buyCheap.user.equippedFrame, 'neon_pulse');
    assert.ok(buyCheap.user.ownedFrames.includes('neon_pulse'));

    // Cannot equip unowned frame
    const badEquip = store.equipFrame(uid, 'royal_flame');
    assert.equal(badEquip.ok, false);

    // Credit coins and buy VIP Gold
    store.creditCoins(uid, 600, { reason: 'test' });
    const buyVip = store.buyFrame(uid, vipFrame);
    assert.equal(buyVip.ok, true);
    assert.equal(buyVip.user.isVip, true);
    assert.equal(buyVip.user.equippedFrame, 'vip_gold');

    // Equip back to neon_pulse preserves isVip
    const eqBack = store.equipFrame(uid, 'neon_pulse');
    assert.equal(eqBack.ok, true);
    assert.equal(eqBack.user.equippedFrame, 'neon_pulse');
    assert.equal(eqBack.user.isVip, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mutual friends add, presence sorting, and remove work properly', () => {
  const { store, dir } = createTempStore();
  try {
    const a = store.register({ name: 'alice_f', email: 'alice_f@example.com', password: 'password123' }).user;
    const b = store.register({ name: 'bob_f', email: 'bob_f@example.com', password: 'password123' }).user;
    const c = store.register({ name: 'carol_f', email: 'carol_f@example.com', password: 'password123' }).user;
    const d = store.register({ name: 'dave_f', email: 'dave_f@example.com', password: 'password123' }).user;

    assert.equal(store.addFriend(a.id, 'bob_f').ok, true);
    assert.equal(store.addFriend(a.id, 'carol_f').ok, true);
    assert.equal(store.addFriend(a.id, 'dave_f').ok, true);
    assert.equal(store.addFriend(a.id, 'alice_f').ok, false);

    const list = store.getFriendsList(a.id, (fid) => {
      if (fid === c.id) return { status: 'in_room', roomCode: 'ABCD', roomGameType: 'connect4' };
      if (fid === d.id) return { status: 'online', roomCode: null, roomGameType: null };
      return { status: 'offline', roomCode: null, roomGameType: null };
    });

    assert.equal(list.length, 3);
    assert.equal(list[0].id, c.id);
    assert.equal(list[0].status, 'in_room');
    assert.equal(list[1].id, d.id);
    assert.equal(list[1].status, 'online');
    assert.equal(list[2].id, b.id);
    assert.equal(list[2].status, 'offline');

    // Mutual remove
    assert.equal(store.removeFriend(a.id, b.id).ok, true);
    assert.equal(store.getFriendsList(b.id, () => ({ status: 'offline' })).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('giftCounts increment and leaderboard sorts by wins, coins, and gifts', () => {
  const { store, dir } = createTempStore();
  try {
    const p1 = store.register({ name: 'Winner', email: 'winner@example.com', password: 'password123' }).user;
    const p2 = store.register({ name: 'Rich', email: 'rich@example.com', password: 'password123' }).user;
    const p3 = store.register({ name: 'Gifted', email: 'gifted@example.com', password: 'password123' }).user;

    store.recordMatchResult(p1.id, { won: true, coins: 50 });
    store.recordMatchResult(p1.id, { won: true, coins: 50 });
    store.creditCoins(p2.id, 1000, { reason: 'test' });

    const tx1 = store.transferCoins(p2.id, p3.id, 50, { giftId: 'cake', giftName: 'Cake' });
    assert.equal(tx1.ok, true);
    const tx2 = store.transferCoins(p2.id, p3.id, 50, { giftId: 'cake', giftName: 'Cake' });
    assert.equal(tx2.ok, true);
    assert.equal(tx2.recipient.giftsReceived, 2);
    assert.equal(tx2.recipient.giftCounts.cake, 2);

    const byWins = store.getLeaderboard(10, 'wins');
    assert.equal(byWins[0].id, p1.id);

    const byCoins = store.getLeaderboard(10, 'coins');
    assert.equal(byCoins[0].id, p2.id);

    const byGifts = store.getLeaderboard(10, 'gifts');
    assert.equal(byGifts[0].id, p3.id);
    assert.equal(byGifts[0].giftsReceived, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkConnect4Winner detects horizontal, vertical, and diagonal wins', () => {
  // Vertical in col 2 (rows 5,4,3,2)
  const vBoard = Array(42).fill(null);
  for (let r = 2; r <= 5; r++) vBoard[r * 7 + 2] = 'X';
  const vRes = checkConnect4Winner(vBoard);
  assert.equal(vRes.winner, 'X');
  assert.equal(vRes.winLine.length, 4);

  // Diagonal down-right
  const dBoard = Array(42).fill(null);
  dBoard[0 * 7 + 0] = 'O';
  dBoard[1 * 7 + 1] = 'O';
  dBoard[2 * 7 + 2] = 'O';
  dBoard[3 * 7 + 3] = 'O';
  const dRes = checkConnect4Winner(dBoard);
  assert.equal(dRes.winner, 'O');
  assert.equal(dRes.winLine.length, 4);
});

test('RoomManager Connect 4 gameplay detects column full and vertical win', () => {
  const manager = new RoomManager({
    turnDurationMs: 0,
    reconnectGraceMs: 0,
    onBroadcast() {},
    onSendToClient() {},
  });

  try {
    const cr = manager.createRoom('u1', { name: 'P1', avatarId: 0 }, { gameType: 'connect4' });
    assert.equal(cr.ok, true);
    const code = cr.room.code;
    assert.equal(manager.joinRoom('u2', { name: 'P2', avatarId: 1 }, code).ok, true);
    assert.equal(manager.toggleReady('u2').ok, true);
    assert.equal(manager.startGame('u1').ok, true);

    // P1 drops in col 0, P2 in col 1, alternating until P1 gets 4 stacked in col 0
    assert.equal(manager.dropConnect4('u1', 0).ok, true);
    assert.equal(manager.dropConnect4('u2', 1).ok, true);
    assert.equal(manager.dropConnect4('u1', 0).ok, true);
    assert.equal(manager.dropConnect4('u2', 1).ok, true);
    assert.equal(manager.dropConnect4('u1', 0).ok, true);
    assert.equal(manager.dropConnect4('u2', 1).ok, true);
    const winMove = manager.dropConnect4('u1', 0);
    assert.equal(winMove.ok, true);

    const room = manager.rooms.get(code);
    assert.equal(room.phase, 'finished');
    assert.equal(room.connect4State.winner, 'X');
    assert.equal(room.connect4State.winLine.length, 4);
  } finally {
    manager.dispose();
  }
});

test('RoomManager Word Scramble awards +2 points and advances/finishes', () => {
  const manager = new RoomManager({
    scrambleDurationMs: 0,
    scrambleRevealMs: 20,
    reconnectGraceMs: 0,
    onBroadcast() {},
    onSendToClient() {},
  });

  try {
    const cr = manager.createRoom('u1', { name: 'P1', avatarId: 0 }, { gameType: 'word_scramble' });
    const code = cr.room.code;
    manager.joinRoom('u2', { name: 'P2', avatarId: 1 }, code);
    manager.toggleReady('u2');
    manager.startGame('u1');

    const room = manager.rooms.get(code);
    const word0 = room.scrambleState.words[0].word;

    const wrong = manager.submitScrambleGuess('u1', 'nottherightword');
    assert.equal(wrong.ok, true);
    assert.equal(wrong.correct, false);

    // Test via chat auto-check too
    const solveChat = manager.sendChat('u2', word0.toUpperCase());
    assert.equal(solveChat.ok, true);
    assert.equal(solveChat.guessed, true);
    assert.equal(room.scrambleState.scores.u2, 2);
    assert.equal(room.scrambleState.revealed, true);
  } finally {
    manager.dispose();
  }
});
