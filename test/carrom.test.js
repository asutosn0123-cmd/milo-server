const test = require('node:test');
const assert = require('node:assert/strict');
const { createInitialCoins, simulateShot } = require('../carromPhysics');
const { RoomManager } = require('../roomManager');

test('createInitialCoins creates 1 queen, 9 white, and 9 black coins', () => {
  const coins = createInitialCoins();
  assert.equal(coins.length, 19);
  assert.equal(coins.filter((c) => c.color === 'queen').length, 1);
  assert.equal(coins.filter((c) => c.color === 'white').length, 9);
  assert.equal(coins.filter((c) => c.color === 'black').length, 9);
});

test('simulateShot breaks rack and pockets a coin straight into corner pocket', () => {
  const coins = [
    { id: 'c1', color: 'white', x: 0.25, y: 0.25, pocketed: false },
    { id: 'c2', color: 'black', x: 0.75, y: 0.65, pocketed: false },
  ];
  const res = simulateShot(coins, {
    turn: 'X',
    strikerX: 0.5,
    vx: -0.68,
    vy: -1.49,
  });
  // Shot should keep board valid with same coin ids
  assert.equal(res.coins.length, 2);
  assert.equal(res.clampedShot.strikerX, 0.5);
  assert.equal(typeof res.foul, 'boolean');

  // Direct guaranteed pocket shot along line from (0.50, 0.80) through (0.276, 0.426) to corner pocket (0.052, 0.052)
  const easy = [
    { id: 'w1', color: 'white', x: 0.276, y: 0.426, pocketed: false },
    { id: 'b1', color: 'black', x: 0.80, y: 0.70, pocketed: false },
  ];
  const pocketRes = simulateShot(easy, {
    turn: 'X',
    strikerX: 0.50,
    vx: -0.90,
    vy: -1.50,
  });
  assert.equal(pocketRes.coins[0].pocketed, true);
  assert.ok(pocketRes.pocketedColors.includes('white'));
});

test('RoomManager Carrom lifecycle: create, join, shoot, turn order, and scoring', () => {
  const manager = new RoomManager({
    turnDurationMs: 0,
    reconnectGraceMs: 0,
    onBroadcast() {},
    onSendToClient() {},
  });

  try {
    const cr = manager.createRoom('u1', { name: 'P1', avatarId: 0 }, { gameType: 'carrom' });
    assert.equal(cr.ok, true);
    const code = cr.room.code;
    assert.equal(manager.joinRoom('u2', { name: 'P2', avatarId: 1 }, code).ok, true);
    assert.equal(manager.toggleReady('u2').ok, true);
    assert.equal(manager.startGame('u1').ok, true);

    const room = manager.rooms.get(code);
    assert.equal(room.phase, 'playing');
    assert.equal(room.carromState.coins.length, 19);
    assert.equal(room.carromState.turn, 'X');

    // Wrong player rejected
    const wrongTurn = manager.shootCarrom('u2', { strikerX: 0.5, vx: 0, vy: 1.0 });
    assert.equal(wrongTurn.ok, false);

    // Too soft shot rejected
    const weakShot = manager.shootCarrom('u1', { strikerX: 0.5, vx: 0, vy: -0.01 });
    assert.equal(weakShot.ok, false);

    // Valid strong break shot accepted
    const shot = manager.shootCarrom('u1', { strikerX: 0.5, vx: 0.05, vy: -1.6 });
    assert.equal(shot.ok, true);
    assert.equal(room.carromState.seq, 1);
    assert.ok(room.carromState.lastShot);
    assert.equal(room.carromState.lastShot.by, 'X');

    // Verify serialized room carries carromState
    const serialized = manager.serializeRoom(room, 'u1');
    assert.ok(serialized.carromState);
    assert.equal(serialized.carromState.coins.length, 19);
  } finally {
    manager.dispose();
  }
});
