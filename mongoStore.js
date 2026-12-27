const { MongoClient } = require('mongodb');

function resolveDbName(uri, explicitDbName) {
  if (explicitDbName && String(explicitDbName).trim()) {
    return String(explicitDbName).trim();
  }
  try {
    const raw = String(uri || '');
    // Extract path segment after host and before query string (supports mongodb:// & mongodb+srv://)
    const afterProto = raw.replace(/^mongodb(\+srv)?:\/\//i, '');
    const slashIdx = afterProto.indexOf('/');
    if (slashIdx !== -1) {
      const rest = afterProto.slice(slashIdx + 1);
      const dbPart = rest.split('?')[0].split('/')[0].trim();
      if (dbPart) return decodeURIComponent(dbPart);
    }
  } catch {
    // Fall back to default database name below
  }
  return 'milo';
}

class MongoStore {
  constructor({ uri, dbName, clientFactory } = {}) {
    this.uri = String(uri || '').trim();
    this.dbName = resolveDbName(this.uri, dbName);
    this._clientFactory =
      clientFactory ||
      ((connUri) =>
        new MongoClient(connUri, {
          serverSelectionTimeoutMS: 12000,
          connectTimeoutMS: 12000,
          maxPoolSize: 10,
        }));
    this.client = null;
    this.db = null;
    this.usersCol = null;
    this.sessionsCol = null;
    this.globalCol = null;
    this.dmCol = null;
    this._writeQueue = Promise.resolve();
    this._knownSessionIds = new Set();
    this._knownGlobalIds = new Set();
  }

  async connect() {
    if (!this.uri) {
      throw new Error('MONGODB_URI is required to connect MongoStore.');
    }
    this.client = this._clientFactory(this.uri);
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    this.usersCol = this.db.collection('users');
    this.sessionsCol = this.db.collection('sessions');
    this.globalCol = this.db.collection('global_messages');
    this.dmCol = this.db.collection('dm_threads');
    // Best-effort index creation (ignored if mock collection doesn't implement createIndex)
    if (typeof this.usersCol.createIndex === 'function') {
      await Promise.allSettled([
        this.usersCol.createIndex({ emailLower: 1 }, { unique: true, sparse: true }),
        this.usersCol.createIndex({ nameLower: 1 }),
        this.sessionsCol.createIndex({ userId: 1 }),
        this.globalCol.createIndex({ timestamp: 1 }),
      ]);
    }
  }

  async loadAuthState() {
    const userDocs = await this.usersCol.find({}).toArray();
    const users = userDocs.map(({ _id, ...rest }) => ({
      ...rest,
      id: rest.id || String(_id),
    }));

    const sessionDocs = await this.sessionsCol.find({}).toArray();
    const sessions = {};
    this._knownSessionIds.clear();
    for (const doc of sessionDocs) {
      const tokenHash = String(doc._id);
      this._knownSessionIds.add(tokenHash);
      sessions[tokenHash] = {
        userId: doc.userId,
        createdAt: doc.createdAt || 0,
      };
    }
    return { users, sessions };
  }

  async loadChatState() {
    const globalDocs = await this.globalCol.find({}).toArray();
    globalDocs.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    this._knownGlobalIds.clear();
    const globalMessages = globalDocs.map(({ _id, ...rest }) => {
      const id = rest.id || String(_id);
      this._knownGlobalIds.add(id);
      return { ...rest, id };
    });

    const dmDocs = await this.dmCol.find({}).toArray();
    const dmThreads = {};
    for (const doc of dmDocs) {
      const key = String(doc._id);
      dmThreads[key] = Array.isArray(doc.messages) ? doc.messages : [];
    }
    return { globalMessages, dmThreads };
  }

  _enqueue(task) {
    const run = this._writeQueue.then(task, task);
    this._writeQueue = run.catch((err) => {
      console.error('[mongoStore] Write error:', err?.message || err);
    });
    return run;
  }

  saveAuthState(users, sessions) {
    // Deep-clone snapshot synchronously so subsequent in-memory mutations don't race the async write
    const userSnap = users.map((u) => JSON.parse(JSON.stringify(u)));
    const sessionSnap = JSON.parse(JSON.stringify(sessions || {}));

    return this._enqueue(async () => {
      const userOps = userSnap.map((u) => ({
        replaceOne: {
          filter: { _id: u.id },
          replacement: { _id: u.id, ...u },
          upsert: true,
        },
      }));
      if (userOps.length > 0) {
        await this.usersCol.bulkWrite(userOps, { ordered: false });
      }

      const nextSessionIds = new Set(Object.keys(sessionSnap));
      const sessionOps = [];
      for (const [tokenHash, data] of Object.entries(sessionSnap)) {
        sessionOps.push({
          replaceOne: {
            filter: { _id: tokenHash },
            replacement: { _id: tokenHash, userId: data.userId, createdAt: data.createdAt || 0 },
            upsert: true,
          },
        });
      }
      for (const oldId of this._knownSessionIds) {
        if (!nextSessionIds.has(oldId)) {
          sessionOps.push({ deleteOne: { filter: { _id: oldId } } });
        }
      }
      if (sessionOps.length > 0) {
        await this.sessionsCol.bulkWrite(sessionOps, { ordered: false });
      }
      this._knownSessionIds = nextSessionIds;
    });
  }

  saveChatState(globalMessages, dmThreads) {
    const globalSnap = (globalMessages || []).map((m) => JSON.parse(JSON.stringify(m)));
    const dmSnap = JSON.parse(JSON.stringify(dmThreads || {}));

    return this._enqueue(async () => {
      const nextGlobalIds = new Set(globalSnap.map((m) => m.id));
      const globalOps = globalSnap.map((m) => ({
        replaceOne: {
          filter: { _id: m.id },
          replacement: { _id: m.id, ...m },
          upsert: true,
        },
      }));
      for (const oldId of this._knownGlobalIds) {
        if (!nextGlobalIds.has(oldId)) {
          globalOps.push({ deleteOne: { filter: { _id: oldId } } });
        }
      }
      if (globalOps.length > 0) {
        await this.globalCol.bulkWrite(globalOps, { ordered: false });
      }
      this._knownGlobalIds = nextGlobalIds;

      const dmOps = Object.entries(dmSnap).map(([threadKey, messages]) => ({
        replaceOne: {
          filter: { _id: threadKey },
          replacement: { _id: threadKey, messages: Array.isArray(messages) ? messages : [] },
          upsert: true,
        },
      }));
      if (dmOps.length > 0) {
        await this.dmCol.bulkWrite(dmOps, { ordered: false });
      }
    });
  }

  async flush() {
    await this._writeQueue;
  }

  async close() {
    await this.flush();
    if (this.client && typeof this.client.close === 'function') {
      await this.client.close();
    }
  }
}

module.exports = { MongoStore, resolveDbName };
