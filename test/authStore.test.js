const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AuthStore } = require('../authStore');

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milo-auth-'));
  const file = path.join(dir, 'users.json');
  return { file, store: new AuthStore({ dataFile: file }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('register, login by email/username, reject duplicates and bad password', () => {
  const { store, cleanup } = tempStore();
  try {
    const reg = store.register({
      name: 'Riya',
      email: 'Riya@Example.com',
      password: 'secretpassword',
      avatarId: 3,
    });
    assert.equal(reg.ok, true);
    assert.equal(reg.status, 201);
    assert.equal(reg.user.email, 'riya@example.com');
    assert.equal(reg.user.coins, 200);
    assert.equal(reg.user.avatarId, 3);
    assert.equal(reg.user.passwordHash, undefined);

    // Duplicate email rejected
    const dupEmail = store.register({
      name: 'Riya2',
      email: 'riya@example.com',
      password: 'secretpassword',
    });
    assert.equal(dupEmail.ok, false);
    assert.equal(dupEmail.status, 409);

    // Duplicate username rejected
    const dupName = store.register({
      name: 'riya',
      email: 'other@example.com',
      password: 'secretpassword',
    });
    assert.equal(dupName.ok, false);
    assert.equal(dupName.status, 409);

    // Login by email
    const l1 = store.login({ identifier: 'riya@example.com', password: 'secretpassword' });
    assert.equal(l1.ok, true);
    assert.equal(l1.user.id, reg.user.id);

    // Login by username
    const l2 = store.login({ identifier: 'Riya', password: 'secretpassword' });
    assert.equal(l2.ok, true);
    assert.equal(l2.user.id, reg.user.id);

    // Wrong password rejected
    const bad = store.login({ identifier: 'riya@example.com', password: 'wrong' });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 401);
  } finally {
    cleanup();
  }
});

test('sessions persist across reload, update profile, record wins, and logout invalidates token', () => {
  const { file, store, cleanup } = tempStore();
  try {
    const reg = store.register({
      name: 'Arjun',
      email: 'arjun@milo.app',
      password: 'password123',
      avatarId: 2,
    });
    assert.equal(reg.ok, true);

    const updated = store.updateProfile(reg.token, { name: 'ArjunPro', avatarId: 5 });
    assert.equal(updated.ok, true);
    assert.equal(updated.user.name, 'ArjunPro');
    assert.equal(updated.user.avatarId, 5);

    const won = store.recordMatchResult(reg.user.id, { won: true, coins: 50 });
    assert.equal(won.coins, 250);
    assert.equal(won.wins, 1);
    assert.equal(won.streak, 1);

    // Reload store from disk
    const reloaded = new AuthStore({ dataFile: file });
    const restored = reloaded.getUserByToken(reg.token);
    assert.ok(restored);
    assert.equal(restored.name, 'ArjunPro');
    assert.equal(restored.coins, 250);

    // Logout removes session
    reloaded.logout(reg.token);
    assert.equal(reloaded.getUserByToken(reg.token), null);
  } finally {
    cleanup();
  }
});

test('getLeaderboard ranks players by wins then coins without leaking secrets', () => {
  const { store, cleanup } = tempStore();
  try {
    const a = store.register({ name: 'Alpha', email: 'a@milo.app', password: 'password123', avatarId: 0 });
    const b = store.register({ name: 'Bravo', email: 'b@milo.app', password: 'password123', avatarId: 1 });
    store.recordMatchResult(b.user.id, { won: true, coins: 50 });
    store.recordMatchResult(b.user.id, { won: true, coins: 50 });
    store.recordMatchResult(a.user.id, { won: true, coins: 50 });

    const board = store.getLeaderboard(10);
    assert.equal(board.length, 2);
    assert.equal(board[0].name, 'Bravo');
    assert.equal(board[0].rank, 1);
    assert.equal(board[0].wins, 2);
    assert.equal(board[0].email, undefined);
    assert.equal(board[0].passwordHash, undefined);
    assert.equal(board[1].name, 'Alpha');
    assert.equal(board[1].rank, 2);
  } finally {
    cleanup();
  }
});
