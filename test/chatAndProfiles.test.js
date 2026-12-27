const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AuthStore } = require('../authStore');
const { ChatStore } = require('../chatStore');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'milo-chat-test-'));
}

test('searchUsers, addFriendById, and getPublicProfileById work safely without leaking secrets', () => {
  const dir = createTempDir();
  try {
    const store = new AuthStore({ dataFile: path.join(dir, 'users.json') });
    const a = store.register({ name: 'Aarav', email: 'aarav@example.com', password: 'password123' }).user;
    const b = store.register({ name: 'Aanya', email: 'aanya@example.com', password: 'password123' }).user;
    const c = store.register({ name: 'Rohan', email: 'rohan@example.com', password: 'password123' }).user;

    const search = store.searchUsers('aa', a.id);
    assert.equal(search.length, 1);
    assert.equal(search[0].id, b.id);
    assert.equal(search[0].isFriend, false);
    assert.equal('email' in search[0], false);

    // Add friend by id
    const added = store.addFriendById(a.id, b.id);
    assert.equal(added.ok, true);

    const profileB = store.getPublicProfileById(b.id, a.id, () => ({
      status: 'in_room',
      roomCode: 'XYZ123',
      roomGameType: 'carrom',
    }));
    assert.equal(profileB.isFriend, true);
    assert.equal(profileB.status, 'in_room');
    assert.equal(profileB.roomCode, 'XYZ123');
    assert.equal('passwordHash' in profileB, false);
    assert.equal('email' in profileB, false);

    const searchAll = store.searchUsers('', a.id);
    assert.equal(searchAll.length, 2);
    assert.equal(searchAll.find((u) => u.id === c.id).isFriend, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ChatStore handles global chat, private DMs, unreadCount, and seenAt marks', () => {
  const dir = createTempDir();
  try {
    const chatFile = path.join(dir, 'chats.json');
    const chat = new ChatStore({ dataFile: chatFile });

    const g1 = chat.addGlobalMessage({
      senderId: 'u1',
      senderName: 'Aarav',
      avatarId: 0,
      text: 'Anyone up for Carrom?',
    });
    assert.equal(g1.ok, true);
    assert.equal(chat.getGlobalHistory().length, 1);

    // Send 2 DMs from u1 to u2
    const d1 = chat.addDirectMessage({ fromId: 'u1', fromName: 'Aarav', fromAvatarId: 0, toId: 'u2', text: 'Hey!' });
    const d2 = chat.addDirectMessage({ fromId: 'u1', fromName: 'Aarav', fromAvatarId: 0, toId: 'u2', text: 'Join my room' });
    assert.equal(d1.message.seenAt, null);
    assert.equal(d2.message.seenAt, null);

    // Before reading: unreadCount for u2 is 2
    let convsU2 = chat.getConversationsForUser('u2');
    assert.equal(convsU2.length, 1);
    assert.equal(convsU2[0].unreadCount, 2);
    assert.equal(convsU2[0].lastSeenAt, null);

    // Mark seen by u2
    const seen = chat.markThreadSeen('u2', 'u1');
    assert.equal(seen.updated, 2);
    assert.ok(seen.seenAt > 0);

    // After reading: unreadCount is 0 and messages carry seenAt
    convsU2 = chat.getConversationsForUser('u2');
    assert.equal(convsU2[0].unreadCount, 0);
    assert.ok(convsU2[0].lastSeenAt > 0);

    // Persisted reload keeps seenAt
    const reloaded = new ChatStore({ dataFile: chatFile });
    const hist = reloaded.getDirectHistory('u1', 'u2');
    assert.equal(hist.length, 2);
    assert.ok(hist[0].seenAt > 0);
    assert.ok(hist[1].seenAt > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
