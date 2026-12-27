const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_DATA_FILE = path.join(__dirname, 'data', 'users.json');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function sanitizeUsername(raw) {
  return String(raw || '')
    .replace(/[^\p{L}\p{N}\s._-]/gu, '')
    .trim()
    .slice(0, 18);
}

function sanitizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function sanitizeAvatar(raw) {
  const id = Number.parseInt(raw, 10);
  if (Number.isNaN(id) || id < 0 || id > 7) return 0;
  return id;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

class AuthStore {
  constructor(options = {}) {
    this.dataFile = options.dataFile || DEFAULT_DATA_FILE;
    this.onSave = typeof options.onSave === 'function' ? options.onSave : null;
    this.disableFileSave = Boolean(options.disableFileSave);
    this.users = []; // [{ id, name, email, emailLower, nameLower, avatarId, salt, passwordHash, coins, wins, streak, createdAt }]
    this.sessions = {}; // tokenHash -> { userId, createdAt }
    if (!options.skipInitialLoad) {
      this._load();
    }
  }

  hydrate({ users, sessions } = {}) {
    this.users = Array.isArray(users) ? users : [];
    this.sessions = sessions && typeof sessions === 'object' ? sessions : {};
  }

  setPersistence({ onSave, disableFileSave = true } = {}) {
    this.onSave = typeof onSave === 'function' ? onSave : null;
    this.disableFileSave = Boolean(disableFileSave);
  }

  _load() {
    try {
      if (!fs.existsSync(this.dataFile)) return;
      const raw = fs.readFileSync(this.dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.users)) this.users = parsed.users;
      if (parsed.sessions && typeof parsed.sessions === 'object') {
        this.sessions = parsed.sessions;
      }
    } catch {
      this.users = [];
      this.sessions = {};
    }
  }

  _save() {
    if (this.onSave) {
      this.onSave(this.users, this.sessions);
    }
    if (this.disableFileSave) return;
    const dir = path.dirname(this.dataFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.dataFile}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ users: this.users, sessions: this.sessions }, null, 2),
      'utf8'
    );
    fs.renameSync(tmp, this.dataFile);
  }

  toPublicUser(user) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      avatarId: user.avatarId,
      coins: user.coins,
      wins: user.wins,
      streak: user.streak,
      giftsReceived: user.giftsReceived || 0,
      giftCounts: user.giftCounts ? { ...user.giftCounts } : {},
      ownedFrames: Array.isArray(user.ownedFrames) && user.ownedFrames.length > 0
        ? [...user.ownedFrames]
        : ['none'],
      equippedFrame: user.equippedFrame || 'none',
      isVip: Boolean(user.isVip),
      friendsCount: Array.isArray(user.friends) ? user.friends.length : 0,
      lastDailyClaimAt: user.lastDailyClaimAt || 0,
      createdAt: user.createdAt,
    };
  }

  register({ name, email, password, avatarId = 0 } = {}) {
    const cleanName = sanitizeUsername(name);
    const cleanEmail = sanitizeEmail(email);
    const rawPassword = String(password || '');

    if (cleanName.length < 2) {
      return { ok: false, status: 400, error: 'Username must be at least 2 characters.' };
    }
    if (!EMAIL_RE.test(cleanEmail)) {
      return { ok: false, status: 400, error: 'Please enter a valid email address.' };
    }
    if (rawPassword.length < 6) {
      return { ok: false, status: 400, error: 'Password must be at least 6 characters.' };
    }

    const emailLower = cleanEmail.toLowerCase();
    const nameLower = cleanName.toLowerCase();

    if (this.users.some((u) => u.emailLower === emailLower)) {
      return { ok: false, status: 409, error: 'An account with this email already exists.' };
    }
    if (this.users.some((u) => u.nameLower === nameLower)) {
      return { ok: false, status: 409, error: 'That username is already taken. Try another!' };
    }

    const { salt, hash } = hashPassword(rawPassword);
    const user = {
      id: `user-${crypto.randomUUID()}`,
      name: cleanName,
      email: cleanEmail,
      emailLower,
      nameLower,
      avatarId: sanitizeAvatar(avatarId),
      salt,
      passwordHash: hash,
      coins: 200,
      wins: 0,
      streak: 0,
      createdAt: Date.now(),
    };

    const token = crypto.randomBytes(32).toString('hex');
    this.users.push(user);
    this.sessions[hashToken(token)] = {
      userId: user.id,
      createdAt: Date.now(),
    };
    this._save();

    return { ok: true, status: 201, token, user: this.toPublicUser(user) };
  }

  login({ identifier, email, password } = {}) {
    const rawId = String(identifier ?? email ?? '').trim();
    const rawPassword = String(password || '');

    if (!rawId || !rawPassword) {
      return { ok: false, status: 400, error: 'Enter your email/username and password.' };
    }

    const lookup = rawId.toLowerCase();
    const user = this.users.find(
      (u) => u.emailLower === lookup || u.nameLower === lookup
    );

    if (!user || !verifyPassword(rawPassword, user.salt, user.passwordHash)) {
      return { ok: false, status: 401, error: 'Invalid email/username or password.' };
    }

    const token = crypto.randomBytes(32).toString('hex');
    this.sessions[hashToken(token)] = {
      userId: user.id,
      createdAt: Date.now(),
    };
    this._save();

    return { ok: true, status: 200, token, user: this.toPublicUser(user) };
  }

  getUserByToken(token) {
    if (!token || typeof token !== 'string') return null;
    const session = this.sessions[hashToken(token)];
    if (!session) return null;
    const user = this.users.find((u) => u.id === session.userId);
    return user ? this.toPublicUser(user) : null;
  }

  _findMutableUserByToken(token) {
    if (!token || typeof token !== 'string') return null;
    const session = this.sessions[hashToken(token)];
    if (!session) return null;
    return this.users.find((u) => u.id === session.userId) || null;
  }

  updateProfile(token, { name, avatarId } = {}) {
    const user = this._findMutableUserByToken(token);
    if (!user) {
      return { ok: false, status: 401, error: 'Session expired. Please log in again.' };
    }

    if (name !== undefined) {
      const cleanName = sanitizeUsername(name);
      if (cleanName.length < 2) {
        return { ok: false, status: 400, error: 'Username must be at least 2 characters.' };
      }
      const nameLower = cleanName.toLowerCase();
      if (
        nameLower !== user.nameLower &&
        this.users.some((u) => u.id !== user.id && u.nameLower === nameLower)
      ) {
        return { ok: false, status: 409, error: 'That username is already taken.' };
      }
      user.name = cleanName;
      user.nameLower = nameLower;
    }

    if (avatarId !== undefined) {
      user.avatarId = sanitizeAvatar(avatarId);
    }

    this._save();
    return { ok: true, status: 200, user: this.toPublicUser(user) };
  }

  recordMatchResult(userId, { won = false, coins = 0 } = {}) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return null;
    if (won) {
      user.wins += 1;
      user.streak += 1;
      user.coins += Math.max(0, Number(coins) || 50);
    } else {
      user.streak = 0;
    }
    this._save();
    return this.toPublicUser(user);
  }

  getUserById(userId) {
    const user = this.users.find((u) => u.id === userId);
    return user ? this.toPublicUser(user) : null;
  }

  _appendTx(user, entry) {
    if (!Array.isArray(user.transactions)) user.transactions = [];
    user.transactions.push({ ...entry, ts: Date.now() });
    if (user.transactions.length > 20) {
      user.transactions.splice(0, user.transactions.length - 20);
    }
  }

  creditCoins(userId, amount, { reason = 'purchase', ref = '' } = {}) {
    const coins = Math.floor(Number(amount) || 0);
    if (coins <= 0) {
      return { ok: false, status: 400, error: 'Invalid coin amount.' };
    }
    const user = this.users.find((u) => u.id === userId);
    if (!user) {
      return { ok: false, status: 404, error: 'Account not found.' };
    }
    user.coins += coins;
    this._appendTx(user, { type: reason, amount: coins, ref });
    this._save();
    return { ok: true, status: 200, user: this.toPublicUser(user) };
  }

  claimDailyBonus(userId, amount = 50, cooldownMs = 24 * 60 * 60 * 1000) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) {
      return { ok: false, status: 404, error: 'Account not found.' };
    }
    const now = Date.now();
    const last = user.lastDailyClaimAt || 0;
    const remainingMs = (last + cooldownMs) - now;
    if (remainingMs > 0) {
      const hours = Math.ceil(remainingMs / (60 * 60 * 1000));
      return {
        ok: false,
        status: 429,
        error: `Daily bonus already claimed! Come back in ~${hours}h.`,
      };
    }
    user.lastDailyClaimAt = now;
    user.coins += amount;
    this._appendTx(user, { type: 'daily_bonus', amount });
    this._save();
    return { ok: true, status: 200, amount, user: this.toPublicUser(user) };
  }

  transferCoins(fromUserId, toUserId, amount, { giftId = '', giftName = '' } = {}) {
    const coins = Math.floor(Number(amount) || 0);
    if (coins <= 0) {
      return { ok: false, status: 400, error: 'Invalid gift cost.' };
    }
    if (fromUserId === toUserId) {
      return { ok: false, status: 400, error: 'You cannot send a gift to yourself.' };
    }
    const sender = this.users.find((u) => u.id === fromUserId);
    if (!sender) {
      return { ok: false, status: 404, error: 'Sender account not found.' };
    }
    if (sender.coins < coins) {
      return {
        ok: false,
        status: 400,
        error: `Not enough coins! Need ${coins} coins (you have ${sender.coins}).`,
      };
    }
    sender.coins -= coins;
    this._appendTx(sender, { type: 'gift_sent', amount: -coins, ref: `${giftId}:${toUserId}` });

    const recipient = this.users.find((u) => u.id === toUserId);
    if (recipient) {
      recipient.coins += coins;
      recipient.giftsReceived = (recipient.giftsReceived || 0) + 1;
      if (!recipient.giftCounts || typeof recipient.giftCounts !== 'object') {
        recipient.giftCounts = {};
      }
      const gKey = giftId || 'gift';
      recipient.giftCounts[gKey] = (recipient.giftCounts[gKey] || 0) + 1;
      this._appendTx(recipient, { type: 'gift_received', amount: coins, ref: `${gKey}:${fromUserId}` });
    }
    this._save();
    return {
      ok: true,
      status: 200,
      sender: this.toPublicUser(sender),
      recipient: recipient ? this.toPublicUser(recipient) : null,
      giftName,
    };
  }

  buyFrame(userId, frame) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return { ok: false, status: 404, error: 'Account not found.' };
    if (!frame || !frame.id) return { ok: false, status: 400, error: 'Unknown frame.' };

    if (!Array.isArray(user.ownedFrames)) user.ownedFrames = ['none'];
    if (user.ownedFrames.includes(frame.id)) {
      user.equippedFrame = frame.id;
      if (frame.grantsVip) user.isVip = true;
      this._save();
      return { ok: true, status: 200, alreadyOwned: true, user: this.toPublicUser(user) };
    }

    const cost = Math.max(0, Math.floor(Number(frame.cost) || 0));
    if (user.coins < cost) {
      return {
        ok: false,
        status: 400,
        error: `Not enough coins! Need ${cost} coins (you have ${user.coins}).`,
      };
    }

    user.coins -= cost;
    user.ownedFrames.push(frame.id);
    user.equippedFrame = frame.id;
    if (frame.grantsVip) user.isVip = true;
    this._appendTx(user, { type: 'frame_buy', amount: -cost, ref: frame.id });
    this._save();
    return { ok: true, status: 200, user: this.toPublicUser(user) };
  }

  equipFrame(userId, frameId) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return { ok: false, status: 404, error: 'Account not found.' };
    const id = String(frameId || 'none').trim();
    const owned = Array.isArray(user.ownedFrames) ? user.ownedFrames : ['none'];
    if (id !== 'none' && !owned.includes(id)) {
      return { ok: false, status: 400, error: 'Unlock this frame in the Shop first.' };
    }
    user.equippedFrame = id;
    this._save();
    return { ok: true, status: 200, user: this.toPublicUser(user) };
  }

  addFriend(userId, targetUsername) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return { ok: false, status: 404, error: 'Account not found.' };
    const clean = String(targetUsername || '').trim().toLowerCase();
    if (!clean) return { ok: false, status: 400, error: 'Enter a friend username.' };

    const target = this.users.find(
      (u) => u.nameLower === clean || u.emailLower === clean
    );
    if (!target) {
      return { ok: false, status: 404, error: `Player "${targetUsername}" not found.` };
    }
    if (target.id === user.id) {
      return { ok: false, status: 400, error: 'You cannot add yourself as a friend.' };
    }

    if (!Array.isArray(user.friends)) user.friends = [];
    if (user.friends.includes(target.id)) {
      return { ok: false, status: 409, error: `${target.name} is already in your friends list.` };
    }
    user.friends.push(target.id);
    // Mutual add so both players see each other smoothly
    if (!Array.isArray(target.friends)) target.friends = [];
    if (!target.friends.includes(user.id)) target.friends.push(user.id);

    this._save();
    return { ok: true, status: 200, friend: this.toPublicUser(target), user: this.toPublicUser(user) };
  }

  removeFriend(userId, friendId) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return { ok: false, status: 404, error: 'Account not found.' };
    if (!Array.isArray(user.friends)) user.friends = [];
    user.friends = user.friends.filter((id) => id !== friendId);
    const target = this.users.find((u) => u.id === friendId);
    if (target && Array.isArray(target.friends)) {
      target.friends = target.friends.filter((id) => id !== userId);
    }
    this._save();
    return { ok: true, status: 200, user: this.toPublicUser(user) };
  }

  addFriendById(userId, targetId) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return { ok: false, status: 404, error: 'Account not found.' };
    const target = this.users.find((u) => u.id === targetId);
    if (!target) return { ok: false, status: 404, error: 'Player not found.' };
    if (target.id === user.id) {
      return { ok: false, status: 400, error: 'You cannot add yourself as a friend.' };
    }
    if (!Array.isArray(user.friends)) user.friends = [];
    if (user.friends.includes(target.id)) {
      return { ok: false, status: 409, error: `${target.name} is already in your friends list.` };
    }
    user.friends.push(target.id);
    if (!Array.isArray(target.friends)) target.friends = [];
    if (!target.friends.includes(user.id)) target.friends.push(user.id);
    this._save();
    return { ok: true, status: 200, friend: this.toPublicUser(target), user: this.toPublicUser(user) };
  }

  searchUsers(query, viewerId = null, limit = 20, statusLookup = () => ({ status: 'offline', roomCode: null, roomGameType: null })) {
    const q = String(query || '').trim().toLowerCase();
    const viewer = viewerId ? this.users.find((u) => u.id === viewerId) : null;
    const friendSet = new Set(viewer && Array.isArray(viewer.friends) ? viewer.friends : []);
    const max = Math.max(1, Math.min(50, Number(limit) || 20));

    return this.users
      .filter((u) => {
        if (viewerId && u.id === viewerId) return false;
        if (!q) return true;
        return u.nameLower.includes(q) || u.emailLower === q;
      })
      .sort((a, b) => (b.wins - a.wins) || a.name.localeCompare(b.name))
      .slice(0, max)
      .map((u) => {
        const presence = statusLookup(u.id) || { status: 'offline', roomCode: null, roomGameType: null };
        return {
          id: u.id,
          name: u.name,
          avatarId: u.avatarId,
          equippedFrame: u.equippedFrame || 'none',
          isVip: Boolean(u.isVip),
          wins: u.wins,
          giftsReceived: u.giftsReceived || 0,
          isFriend: friendSet.has(u.id),
          status: presence.status,
          roomCode: presence.roomCode,
          roomGameType: presence.roomGameType,
        };
      });
  }

  getFriendsList(userId, statusLookup = () => ({ status: 'offline', roomCode: null, roomGameType: null })) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return [];
    const ids = Array.isArray(user.friends) ? user.friends : [];
    const list = [];
    for (const fid of ids) {
      const f = this.users.find((u) => u.id === fid);
      if (!f) continue;
      const presence = statusLookup(fid) || { status: 'offline', roomCode: null, roomGameType: null };
      list.push({
        id: f.id,
        name: f.name,
        avatarId: f.avatarId,
        equippedFrame: f.equippedFrame || 'none',
        isVip: Boolean(f.isVip),
        wins: f.wins,
        giftsReceived: f.giftsReceived || 0,
        status: presence.status,
        roomCode: presence.roomCode,
        roomGameType: presence.roomGameType,
      });
    }
    const rank = { in_room: 0, online: 1, offline: 2 };
    return list.sort((a, b) => (rank[a.status] - rank[b.status]) || a.name.localeCompare(b.name));
  }

  getLeaderboard(limit = 20, sortBy = 'wins') {
    const max = Math.max(1, Math.min(100, Number(limit) || 20));
    const mode = ['wins', 'coins', 'gifts'].includes(sortBy) ? sortBy : 'wins';
    return [...this.users]
      .sort((a, b) => {
        if (mode === 'coins') {
          return (b.coins - a.coins) || (b.wins - a.wins) || (a.createdAt - b.createdAt);
        }
        if (mode === 'gifts') {
          return ((b.giftsReceived || 0) - (a.giftsReceived || 0)) || (b.wins - a.wins) || (a.createdAt - b.createdAt);
        }
        return (b.wins - a.wins) || (b.coins - a.coins) || (a.createdAt - b.createdAt);
      })
      .slice(0, max)
      .map((u, idx) => ({
        rank: idx + 1,
        id: u.id,
        name: u.name,
        avatarId: u.avatarId,
        equippedFrame: u.equippedFrame || 'none',
        isVip: Boolean(u.isVip),
        wins: u.wins,
        coins: u.coins,
        giftsReceived: u.giftsReceived || 0,
        streak: u.streak,
      }));
  }

  getPublicProfileById(targetId, viewerId = null, statusLookup = () => ({ status: 'offline', roomCode: null, roomGameType: null })) {
    const target = this.users.find((u) => u.id === targetId);
    if (!target) return null;
    const viewer = viewerId ? this.users.find((u) => u.id === viewerId) : null;
    const isFriend = Boolean(viewer && Array.isArray(viewer.friends) && viewer.friends.includes(target.id));
    const presence = statusLookup(target.id) || { status: 'offline', roomCode: null, roomGameType: null };

    return {
      id: target.id,
      name: target.name,
      avatarId: target.avatarId,
      equippedFrame: target.equippedFrame || 'none',
      isVip: Boolean(target.isVip),
      wins: target.wins,
      streak: target.streak,
      coins: target.coins,
      giftsReceived: target.giftsReceived || 0,
      giftCounts: target.giftCounts ? { ...target.giftCounts } : {},
      friendsCount: Array.isArray(target.friends) ? target.friends.length : 0,
      isFriend,
      status: presence.status,
      roomCode: presence.roomCode,
      roomGameType: presence.roomGameType,
      createdAt: target.createdAt,
    };
  }

  logout(token) {
    if (!token || typeof token !== 'string') return { ok: true };
    const key = hashToken(token);
    if (this.sessions[key]) {
      delete this.sessions[key];
      this._save();
    }
    return { ok: true };
  }
}

module.exports = { AuthStore, sanitizeUsername, sanitizeEmail };
