const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MongoStore, resolveDbName } = require('../mongoStore');
const { AuthStore } = require('../authStore');
const { ChatStore } = require('../chatStore');

function createMockClientFactory(sharedCollections = new Map()) {
  function getCollection(name) {
    if (!sharedCollections.has(name)) {
      sharedCollections.set(name, new Map());
    }
    const map = sharedCollections.get(name);
    return {
      createIndex: async () => `${name}_idx`,
      find: () => ({
        toArray: async () => Array.from(map.values()).map((d) => JSON.parse(JSON.stringify(d))),
      }),
      bulkWrite: async (ops) => {
        for (const op of ops) {
          if (op.replaceOne) {
            const id = String(op.replaceOne.filter._id);
            map.set(id, JSON.parse(JSON.stringify(op.replaceOne.replacement)));
          } else if (op.deleteOne) {
            const id = String(op.deleteOne.filter._id);
            map.delete(id);
          }
        }
        return { ok: 1 };
      },
    };
  }

  return () => ({
    connect: async () => {},
    close: async () => {},
    db: () => ({
      collection: getCollection,
    }),
  });
}

test('resolveDbName parses URI paths, explicit overrides, and defaults to milo', () => {
  assert.equal(
    resolveDbName('mongodb+srv://u:p@cluster.mongodb.net/milo_prod?retryWrites=true', ''),
    'milo_prod'
  );
  assert.equal(
    resolveDbName('mongodb://127.0.0.1:27017/?directConnection=true', ''),
    'milo'
  );
  assert.equal(
    resolveDbName('mongodb+srv://u:p@cluster.mongodb.net/other', 'custom_db'),
    'custom_db'
  );
});

test('AuthStore persists users and sessions to MongoStore across restarts and removes revoked sessions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'milo-mongo-auth-'));
  const dataFile = path.join(tmpDir, 'users.json');
  const shared = new Map();
  const factory = createMockClientFactory(shared);

  const store1 = new MongoStore({ uri: 'mongodb+srv://demo/milo', clientFactory: factory });
  await store1.connect();

  const auth1 = new AuthStore({ dataFile, skipInitialLoad: true });
  auth1.hydrate(await store1.loadAuthState());
  auth1.setPersistence({
    onSave: (users, sessions) => store1.saveAuthState(users, sessions),
    disableFileSave: true,
  });

  const reg = auth1.register({
    name: 'Aarav',
    email: 'aarav@example.com',
    password: 'password123',
    avatarId: 2,
  });
  assert.equal(reg.ok, true);
  assert.equal(fs.existsSync(dataFile), false, 'Should not write local JSON when MongoDB persistence is active');

  auth1.recordMatchResult(reg.user.id, { won: true, coins: 35 });
  await store1.flush();
  assert.equal(shared.get('users').size, 1);
  assert.equal(shared.get('sessions').size, 1);

  // Logout should delete session doc from MongoDB
  auth1.logout(reg.token);
  await store1.flush();
  assert.equal(shared.get('sessions').size, 0);

  // Simulate server restart / redeploy with brand-new MongoStore + AuthStore
  const store2 = new MongoStore({ uri: 'mongodb+srv://demo/milo', clientFactory: factory });
  await store2.connect();
  const auth2 = new AuthStore({ dataFile, skipInitialLoad: true });
  auth2.hydrate(await store2.loadAuthState());
  auth2.setPersistence({
    onSave: (users, sessions) => store2.saveAuthState(users, sessions),
    disableFileSave: true,
  });

  assert.equal(auth2.getUserByToken(reg.token), null, 'Logged out token must stay revoked after restart');
  const login = auth2.login({ identifier: 'aarav@example.com', password: 'password123' });
  assert.equal(login.ok, true);
  assert.equal(login.user.wins, 1);
  assert.equal(login.user.coins, 235);

  await store2.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('ChatStore persists global messages, DMs, and seenAt marks to MongoStore across restarts', async () => {
  const shared = new Map();
  const factory = createMockClientFactory(shared);

  const store1 = new MongoStore({ uri: 'mongodb+srv://demo/milo', clientFactory: factory });
  await store1.connect();

  const chat1 = new ChatStore({ skipInitialLoad: true });
  chat1.hydrate(await store1.loadChatState());
  chat1.setPersistence({
    onSave: (g, d) => store1.saveChatState(g, d),
    disableFileSave: true,
  });

  const gRes = chat1.addGlobalMessage({ senderId: 'u1', senderName: 'Aarav', avatarId: 0, text: 'Hello Milo!' });
  assert.equal(gRes.ok, true);
  const dmRes = chat1.addDirectMessage({ fromId: 'u1', fromName: 'Aarav', toId: 'u2', text: 'Play Carrom?' });
  assert.equal(dmRes.ok, true);
  chat1.markThreadSeen('u2', 'u1');
  await store1.flush();

  // Simulate redeploy
  const store2 = new MongoStore({ uri: 'mongodb+srv://demo/milo', clientFactory: factory });
  await store2.connect();
  const chat2 = new ChatStore({ skipInitialLoad: true });
  chat2.hydrate(await store2.loadChatState());

  assert.equal(chat2.getGlobalHistory().length, 1);
  assert.equal(chat2.getGlobalHistory()[0].text, 'Hello Milo!');
  const hist = chat2.getDirectHistory('u1', 'u2');
  assert.equal(hist.length, 1);
  assert.equal(hist[0].text, 'Play Carrom?');
  assert.ok(hist[0].seenAt > 0);

  await store2.close();
});
