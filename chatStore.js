const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_GLOBAL_MESSAGES = 80;
const MAX_DM_MESSAGES = 100;
const MAX_TEXT_LEN = 220;

function dmThreadKey(a, b) {
  return [String(a), String(b)].sort().join('::');
}

class ChatStore {
  constructor({ dataFile, onSave, disableFileSave = false, skipInitialLoad = false } = {}) {
    this.dataFile = dataFile || path.join(__dirname, 'data', 'chats.json');
    this.onSave = typeof onSave === 'function' ? onSave : null;
    this.disableFileSave = Boolean(disableFileSave);
    this.globalMessages = [];
    this.dmThreads = {}; // threadKey -> Message[]
    if (!skipInitialLoad) {
      this._load();
    }
  }

  hydrate({ globalMessages, dmThreads } = {}) {
    this.globalMessages = Array.isArray(globalMessages)
      ? globalMessages.slice(-MAX_GLOBAL_MESSAGES)
      : [];
    this.dmThreads = dmThreads && typeof dmThreads === 'object' ? dmThreads : {};
  }

  setPersistence({ onSave, disableFileSave = true } = {}) {
    this.onSave = typeof onSave === 'function' ? onSave : null;
    this.disableFileSave = Boolean(disableFileSave);
  }

  _load() {
    try {
      if (!fs.existsSync(this.dataFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.dataFile, 'utf8'));
      if (Array.isArray(raw.globalMessages)) {
        this.globalMessages = raw.globalMessages.slice(-MAX_GLOBAL_MESSAGES);
      }
      if (raw.dmThreads && typeof raw.dmThreads === 'object') {
        this.dmThreads = raw.dmThreads;
      }
    } catch {
      this.globalMessages = [];
      this.dmThreads = {};
    }
  }

  _save() {
    if (this.onSave) {
      this.onSave(this.globalMessages, this.dmThreads);
    }
    if (this.disableFileSave) return;
    try {
      const dir = path.dirname(this.dataFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.dataFile}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({
          globalMessages: this.globalMessages,
          dmThreads: this.dmThreads,
        }),
        'utf8'
      );
      fs.renameSync(tmp, this.dataFile);
    } catch {
      // Non-fatal persistence failure
    }
  }

  addGlobalMessage({ senderId, senderName, avatarId, equippedFrame = 'none', isVip = false, text }) {
    const clean = String(text || '').trim().slice(0, MAX_TEXT_LEN);
    if (!clean) return { ok: false, error: 'Message cannot be empty.' };

    const message = {
      id: crypto.randomUUID(),
      senderId,
      senderName: String(senderName || 'Player').slice(0, 24),
      avatarId: Number.isFinite(Number(avatarId)) ? Number(avatarId) : 0,
      equippedFrame: String(equippedFrame || 'none'),
      isVip: Boolean(isVip),
      text: clean,
      timestamp: Date.now(),
    };

    this.globalMessages.push(message);
    if (this.globalMessages.length > MAX_GLOBAL_MESSAGES) {
      this.globalMessages.splice(0, this.globalMessages.length - MAX_GLOBAL_MESSAGES);
    }
    this._save();
    return { ok: true, message };
  }

  getGlobalHistory(limit = 50) {
    const max = Math.max(1, Math.min(MAX_GLOBAL_MESSAGES, Number(limit) || 50));
    return this.globalMessages.slice(-max);
  }

  addDirectMessage({ fromId, fromName, fromAvatarId, fromFrame = 'none', fromVip = false, toId, text }) {
    const clean = String(text || '').trim().slice(0, MAX_TEXT_LEN);
    if (!clean) return { ok: false, error: 'Message cannot be empty.' };
    if (!fromId || !toId || fromId === toId) {
      return { ok: false, error: 'Invalid recipient.' };
    }

    const key = dmThreadKey(fromId, toId);
    if (!Array.isArray(this.dmThreads[key])) this.dmThreads[key] = [];

    const message = {
      id: crypto.randomUUID(),
      fromId,
      toId,
      senderName: String(fromName || 'Player').slice(0, 24),
      avatarId: Number.isFinite(Number(fromAvatarId)) ? Number(fromAvatarId) : 0,
      equippedFrame: String(fromFrame || 'none'),
      isVip: Boolean(fromVip),
      text: clean,
      timestamp: Date.now(),
      seenAt: null,
    };

    this.dmThreads[key].push(message);
    if (this.dmThreads[key].length > MAX_DM_MESSAGES) {
      this.dmThreads[key].splice(0, this.dmThreads[key].length - MAX_DM_MESSAGES);
    }
    this._save();
    return { ok: true, message };
  }

  markThreadSeen(readerId, peerId) {
    const key = dmThreadKey(readerId, peerId);
    const list = this.dmThreads[key];
    if (!Array.isArray(list) || list.length === 0) {
      return { updated: 0, seenAt: null };
    }
    const now = Date.now();
    let updated = 0;
    for (const msg of list) {
      if (msg.toId === readerId && msg.fromId === peerId && !msg.seenAt) {
        msg.seenAt = now;
        updated += 1;
      }
    }
    if (updated > 0) this._save();
    return { updated, seenAt: updated > 0 ? now : null };
  }

  getDirectHistory(userA, userB, limit = 60) {
    const key = dmThreadKey(userA, userB);
    const list = this.dmThreads[key] || [];
    const max = Math.max(1, Math.min(MAX_DM_MESSAGES, Number(limit) || 60));
    return list.slice(-max);
  }

  getConversationsForUser(userId, userLookup = () => null) {
    const convs = [];
    for (const [key, messages] of Object.entries(this.dmThreads)) {
      if (!Array.isArray(messages) || messages.length === 0) continue;
      const parts = key.split('::');
      if (parts.length !== 2) continue;
      if (parts[0] !== userId && parts[1] !== userId) continue;
      const peerId = parts[0] === userId ? parts[1] : parts[0];
      const last = messages[messages.length - 1];
      const peer = userLookup(peerId);
      const unreadCount = messages.filter(
        (m) => m.toId === userId && m.fromId === peerId && !m.seenAt
      ).length;
      convs.push({
        peerId,
        peerName: peer?.name || last.senderName || 'Player',
        avatarId: peer?.avatarId ?? last.avatarId ?? 0,
        equippedFrame: peer?.equippedFrame || 'none',
        isVip: Boolean(peer?.isVip),
        status: peer?.status || 'offline',
        lastText: last.text,
        lastFromId: last.fromId,
        lastSeenAt: last.seenAt || null,
        lastTimestamp: last.timestamp,
        unreadCount,
      });
    }
    return convs.sort((a, b) => b.lastTimestamp - a.lastTimestamp);
  }
}

module.exports = { ChatStore, dmThreadKey };
