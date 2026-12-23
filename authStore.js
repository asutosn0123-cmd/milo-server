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
    this.users = []; // [{ id, name, email, emailLower, nameLower, avatarId, salt, passwordHash, coins, wins, streak, createdAt }]
    this.sessions = {}; // tokenHash -> { userId, createdAt }
    this._load();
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
      this._appendTx(recipient, { type: 'gift_received', amount: coins, ref: `${giftId}:${fromUserId}` });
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

  getLeaderboard(limit = 20) {
    const max = Math.max(1, Math.min(100, Number(limit) || 20));
    return [...this.users]
      .sort((a, b) => (b.wins - a.wins) || (b.coins - a.coins) || (a.createdAt - b.createdAt))
      .slice(0, max)
      .map((u, idx) => ({
        rank: idx + 1,
        id: u.id,
        name: u.name,
        avatarId: u.avatarId,
        wins: u.wins,
        coins: u.coins,
        streak: u.streak,
      }));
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
