const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomManager } = require('../roomManager');

test('draw_guess hides secret word from guesser and awards win on correct chat guess', () => {
  const sent = new Map();
  const manager = new RoomManager({
    drawDurationMs: 0,
    onSendToClient: (id, payload) => sent.set(id, payload),
  });

  const c = manager.createRoom('d1', { name: 'Drawer', avatarId: 0 }, { gameType: 'draw_guess' });
  manager.joinRoom('g1', { name: 'Guesser', avatarId: 1 }, c.room.code);
  manager.startGame('d1');

  const drawerView = sent.get('d1').room.drawState;
  const guesserView = sent.get('g1').room.drawState;
  assert.ok(drawerView.word);
  assert.equal(guesserView.word, null);
  assert.ok(guesserView.hint.includes('_'));

  assert.equal(manager.addDrawStroke('d1', { color: 0xFFFFFFFF, width: 4, points: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.6 }] }).ok, true);
  assert.equal(manager.addDrawStroke('g1', { color: 0xFFFFFFFF, width: 4, points: [{ x: 0.1, y: 0.2 }] }).ok, false);

  const wrong = manager.sendChat('g1', 'totallywrongword123');
  assert.equal(wrong.ok, true);
  assert.equal(manager.rooms.get(c.room.code).phase, 'playing');

  const right = manager.sendChat('g1', drawerView.word.toUpperCase());
  assert.equal(right.ok, true);
  assert.equal(right.guessed, true);
  assert.equal(manager.rooms.get(c.room.code).phase, 'finished');
  assert.equal(sent.get('g1').room.drawState.winnerId, 'g1');
  manager.dispose();
});

test('rps hides opponent pick until both lock and crowns first-to-3 champion', () => {
  const sent = new Map();
  const manager = new RoomManager({
    rpsRoundDurationMs: 0,
    onSendToClient: (id, payload) => sent.set(id, payload),
  });

  const c = manager.createRoom('r1', { name: 'One', avatarId: 0 }, { gameType: 'rps' });
  manager.joinRoom('r2', { name: 'Two', avatarId: 1 }, c.room.code);
  manager.startGame('r1');

  manager.makeRpsPick('r1', 'rock');
  assert.equal(sent.get('r1').room.rpsState.myPick, 'rock');
  assert.equal(sent.get('r2').room.rpsState.myPick, null);
  assert.deepEqual(sent.get('r2').room.rpsState.lockedIds, ['r1']);

  manager.makeRpsPick('r2', 'scissors');
  assert.equal(sent.get('r1').room.rpsState.scores.r1, 1);

  manager.makeRpsPick('r1', 'paper');
  manager.makeRpsPick('r2', 'rock');
  manager.makeRpsPick('r1', 'scissors');
  manager.makeRpsPick('r2', 'paper');

  assert.equal(manager.rooms.get(c.room.code).phase, 'finished');
  assert.equal(sent.get('r1').room.rpsState.winnerId, 'r1');
  manager.dispose();
});

test('quiz hides answer before reveal and gives speed bonus to first correct', async () => {
  const sent = new Map();
  const manager = new RoomManager({
    quizQuestionMs: 0,
    quizRevealMs: 25,
    onSendToClient: (id, payload) => sent.set(id, payload),
  });

  const c = manager.createRoom('q1', { name: 'Fast', avatarId: 0 }, { gameType: 'quiz' });
  manager.joinRoom('q2', { name: 'Second', avatarId: 1 }, c.room.code);
  manager.startGame('q1');

  assert.equal(sent.get('q1').room.quizState.answer, null);
  const liveRoom = manager.rooms.get(c.room.code);
  const correctIdx = liveRoom.quizState.questions[0].answer;

  manager.submitQuizAnswer('q1', correctIdx);
  manager.submitQuizAnswer('q2', correctIdx);

  assert.equal(sent.get('q1').room.quizState.revealed, true);
  assert.equal(sent.get('q1').room.quizState.answer, correctIdx);
  assert.equal(sent.get('q1').room.quizState.scores.q1, 2);
  assert.equal(sent.get('q1').room.quizState.scores.q2, 1);

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sent.get('q1').room.quizState.index, 1);
  manager.dispose();
});

test('candy_match tracks monotonic live scores and crowns highest scorer on 2-min end', async () => {
  const manager = new RoomManager({ candyDurationMs: 60 });
  const c = manager.createRoom('c1', { name: 'Sweet', avatarId: 0 }, { gameType: 'candy_match' });
  manager.joinRoom('c2', { name: 'Crush', avatarId: 1 }, c.room.code);
  manager.startGame('c1');

  manager.updateCandyScore('c1', 450, 2);
  manager.updateCandyScore('c2', 300, 1);
  // Regression rejected (kept monotonic)
  manager.updateCandyScore('c1', 100, 0);

  const live = manager.rooms.get(c.room.code);
  assert.equal(live.candyState.scores.c1, 450);
  assert.equal(live.candyState.scores.c2, 300);

  await new Promise((r) => setTimeout(r, 110));
  assert.equal(live.phase, 'finished');
  assert.equal(live.candyState.winnerId, 'c1');
  manager.dispose();
});
