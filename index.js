const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { RoomManager } = require('./roomManager');
const { AuthStore } = require('./authStore');
const { ChatStore } = require('./chatStore');
const { MongoStore } = require('./mongoStore');
const { GIFT_CATALOG, COIN_PACKS, FRAME_CATALOG } = require('./gameData');

function loadEnvFile(filePath = path.join(__dirname, '.env')) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const STATIC_DIR = process.env.STATIC_DIR || path.join(__dirname, '..', 'app', 'build', 'web');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'users.json');
const CHAT_FILE = process.env.CHAT_FILE || path.join(path.dirname(DATA_FILE), 'chats.json');
const MONGODB_URI = String(process.env.MONGODB_URI || '').trim();
const MONGODB_DB_NAME = String(process.env.MONGODB_DB_NAME || '').trim();
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const TURN_DURATION_MS = Number(process.env.TURN_DURATION_MS || 20000);
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS || 30000);
const AUTH_RATE_LIMIT_MAX = Number(process.env.AUTH_RATE_LIMIT_MAX || 30);
const AUTH_RATE_WINDOW_MS = 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

let mongoStore = null;
let storageMode = 'json';
const authStore = new AuthStore({ dataFile: DATA_FILE, skipInitialLoad: Boolean(MONGODB_URI) });
const chatStore = new ChatStore({ dataFile: CHAT_FILE, skipInitialLoad: Boolean(MONGODB_URI) });

const authRateBuckets = new Map(); // ip -> { count, resetAt }

function checkAuthRateLimit(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let bucket = authRateBuckets.get(ip);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + AUTH_RATE_WINDOW_MS };
    authRateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count <= AUTH_RATE_LIMIT_MAX;
}

const rateCleanup = setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of authRateBuckets.entries()) {
    if (now >= bucket.resetAt) authRateBuckets.delete(ip);
  }
}, AUTH_RATE_WINDOW_MS);
if (rateCleanup.unref) rateCleanup.unref();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.apk': 'application/vnd.android.package-archive',
};

const clients = new Map(); // clientId -> { ws, profile, isAlive, userId }
let publicBroadcastTimer = null;

function sendJson(ws, payload) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function respondJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

const roomManager = new RoomManager({
  turnDurationMs: TURN_DURATION_MS,
  reconnectGraceMs: RECONNECT_GRACE_MS,
  onSendToClient(targetClientId, payload) {
    const entry = clients.get(targetClientId);
    if (entry) sendJson(entry.ws, payload);
  },
  onBroadcast(roomCode, payload) {
    if (payload && payload.type === '_public_sync') {
      schedulePublicRoomsBroadcast();
      return;
    }
    const room = roomManager.rooms.get(roomCode);
    if (!room) return;
    const memberIds = [
      ...room.players.map((p) => p.id),
      ...room.spectators.map((s) => s.id),
    ];
    for (const id of memberIds) {
      const entry = clients.get(id);
      if (entry) sendJson(entry.ws, payload);
    }
    schedulePublicRoomsBroadcast();
  },
  onMatchFinished({ winnerId, loserId, coins }) {
    if (winnerId && winnerId.startsWith('user-')) {
      authStore.recordMatchResult(winnerId, { won: true, coins });
    }
    if (loserId && loserId.startsWith('user-')) {
      authStore.recordMatchResult(loserId, { won: false, coins: 0 });
    }
  },
});

function schedulePublicRoomsBroadcast() {
  if (publicBroadcastTimer) return;
  publicBroadcastTimer = setTimeout(() => {
    publicBroadcastTimer = null;
    const payload = {
      type: 'public_rooms',
      rooms: roomManager.getPublicRooms(),
      stats: roomManager.getStats(),
    };
    for (const entry of clients.values()) {
      sendJson(entry.ws, payload);
    }
  }, 150);
  if (publicBroadcastTimer.unref) publicBroadcastTimer.unref();
}

function getUserPresence(fid) {
  const info = roomManager.getUserRoomInfo(fid);
  if (info) return { status: 'in_room', roomCode: info.code, roomGameType: info.gameType };
  if (clients.has(fid)) return { status: 'online', roomCode: null, roomGameType: null };
  return { status: 'offline', roomCode: null, roomGameType: null };
}

function getFriendsForUser(userId) {
  return authStore.getFriendsList(userId, getUserPresence);
}

function getConversationsFor(userId) {
  return chatStore.getConversationsForUser(userId, (pid) => {
    const pub = authStore.getPublicProfileById(pid, userId, getUserPresence);
    if (!pub) return null;
    return pub;
  });
}

function pushFriendsList(userId) {
  const entry = clients.get(userId);
  if (!entry || !entry.userId) return;
  sendJson(entry.ws, {
    type: 'friends_list',
    friends: getFriendsForUser(userId),
  });
}

function serveStaticFile(req, res) {
  if (!fs.existsSync(STATIC_DIR)) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ service: 'milo-server', status: 'ok', ws: '/ws' }));
    return;
  }

  const reqPath = (req.url || '/').split('?')[0];
  let safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  if (safeRel === '/' || safeRel === '\\') safeRel = '/index.html';

  let filePath = path.join(STATIC_DIR, safeRel);
  if (!filePath.startsWith(STATIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(STATIC_DIR, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const pathname = (req.url || '/').split('?')[0];
  if (pathname === '/health') {
    respondJson(res, 200, { status: 'ok', storage: storageMode, ...roomManager.getStats() });
    return;
  }

  if (pathname === '/api/rooms/public') {
    respondJson(res, 200, {
      rooms: roomManager.getPublicRooms(),
      stats: roomManager.getStats(),
    });
    return;
  }

  if (pathname === '/api/leaderboard' && req.method === 'GET') {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const limit = Number(urlObj.searchParams.get('limit') || 20);
    const by = String(urlObj.searchParams.get('by') || 'wins');
    respondJson(res, 200, {
      ok: true,
      sortBy: by,
      leaderboard: authStore.getLeaderboard(limit, by),
    });
    return;
  }

  if (pathname === '/api/shop/catalog' && req.method === 'GET') {
    respondJson(res, 200, {
      ok: true,
      frames: FRAME_CATALOG,
      gifts: GIFT_CATALOG,
      packs: COIN_PACKS,
    });
    return;
  }

  if (pathname === '/api/shop/buy-frame' && req.method === 'POST') {
    try {
      const token = getBearerToken(req);
      const user = authStore.getUserByToken(token);
      if (!user) return respondJson(res, 401, { ok: false, error: 'Please log in first.' });
      const body = await readJsonBody(req);
      const frame = FRAME_CATALOG.find((f) => f.id === String(body.frameId || '').trim());
      if (!frame) return respondJson(res, 400, { ok: false, error: 'Unknown frame.' });
      const result = authStore.buyFrame(user.id, frame);
      if (!result.ok) return respondJson(res, result.status, { ok: false, error: result.error });
      const wsEntry = clients.get(user.id);
      if (wsEntry) {
        wsEntry.profile.equippedFrame = result.user.equippedFrame;
        wsEntry.profile.isVip = result.user.isVip;
        roomManager.updateProfile(user.id, wsEntry.profile);
        sendJson(wsEntry.ws, { type: 'wallet_update', user: result.user });
      }
      respondJson(res, 200, { ok: true, user: result.user });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/shop/equip-frame' && req.method === 'POST') {
    try {
      const token = getBearerToken(req);
      const user = authStore.getUserByToken(token);
      if (!user) return respondJson(res, 401, { ok: false, error: 'Please log in first.' });
      const body = await readJsonBody(req);
      const result = authStore.equipFrame(user.id, body.frameId);
      if (!result.ok) return respondJson(res, result.status, { ok: false, error: result.error });
      const wsEntry = clients.get(user.id);
      if (wsEntry) {
        wsEntry.profile.equippedFrame = result.user.equippedFrame;
        roomManager.updateProfile(user.id, wsEntry.profile);
        sendJson(wsEntry.ws, { type: 'wallet_update', user: result.user });
      }
      respondJson(res, 200, { ok: true, user: result.user });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/friends' && req.method === 'GET') {
    const token = getBearerToken(req);
    const user = authStore.getUserByToken(token);
    if (!user) return respondJson(res, 401, { ok: false, error: 'Please log in first.' });
    const friends = getFriendsForUser(user.id);
    respondJson(res, 200, { ok: true, friends });
    return;
  }

  if (pathname === '/api/friends/add' && req.method === 'POST') {
    try {
      const token = getBearerToken(req);
      const user = authStore.getUserByToken(token);
      if (!user) return respondJson(res, 401, { ok: false, error: 'Please log in first.' });
      const body = await readJsonBody(req);
      const result = authStore.addFriend(user.id, body.username);
      if (!result.ok) return respondJson(res, result.status, { ok: false, error: result.error });
      pushFriendsList(user.id);
      if (result.friend?.id) pushFriendsList(result.friend.id);
      const wsEntry = clients.get(user.id);
      if (wsEntry) sendJson(wsEntry.ws, { type: 'wallet_update', user: result.user });
      respondJson(res, 200, {
        ok: true,
        friend: result.friend,
        user: result.user,
        friends: getFriendsForUser(user.id),
      });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/friends/remove' && req.method === 'POST') {
    try {
      const token = getBearerToken(req);
      const user = authStore.getUserByToken(token);
      if (!user) return respondJson(res, 401, { ok: false, error: 'Please log in first.' });
      const body = await readJsonBody(req);
      const friendId = String(body.friendId || '').trim();
      const result = authStore.removeFriend(user.id, friendId);
      if (!result.ok) return respondJson(res, result.status, { ok: false, error: result.error });
      pushFriendsList(user.id);
      if (friendId) pushFriendsList(friendId);
      const wsEntry = clients.get(user.id);
      if (wsEntry) sendJson(wsEntry.ws, { type: 'wallet_update', user: result.user });
      respondJson(res, 200, {
        ok: true,
        user: result.user,
        friends: getFriendsForUser(user.id),
      });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/users/search' && req.method === 'GET') {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const q = String(urlObj.searchParams.get('q') || '');
    const limit = Number(urlObj.searchParams.get('limit') || 20);
    const token = getBearerToken(req);
    const viewer = token ? authStore.getUserByToken(token) : null;
    const users = authStore.searchUsers(q, viewer?.id || null, limit, getUserPresence);
    respondJson(res, 200, { ok: true, users });
    return;
  }

  if (pathname.startsWith('/api/users/') && pathname.endsWith('/profile') && req.method === 'GET') {
    const targetId = decodeURIComponent(pathname.slice('/api/users/'.length, -'/profile'.length)).trim();
    const token = getBearerToken(req);
    const viewer = token ? authStore.getUserByToken(token) : null;
    const profile = authStore.getPublicProfileById(targetId, viewer?.id || null, getUserPresence);
    if (!profile) return respondJson(res, 404, { ok: false, error: 'Player not found.' });
    respondJson(res, 200, { ok: true, profile });
    return;
  }

  if (pathname === '/api/chat/global' && req.method === 'GET') {
    respondJson(res, 200, { ok: true, messages: chatStore.getGlobalHistory(60) });
    return;
  }

  // Auth Endpoints
  if (pathname === '/api/auth/signup' && req.method === 'POST') {
    if (!checkAuthRateLimit(req)) {
      respondJson(res, 429, { ok: false, error: 'Too many requests. Please wait a minute and try again.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const result = authStore.register(body);
      if (!result.ok) {
        respondJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      respondJson(res, 201, { ok: true, token: result.token, user: result.user });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    if (!checkAuthRateLimit(req)) {
      respondJson(res, 429, { ok: false, error: 'Too many requests. Please wait a minute and try again.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const result = authStore.login(body);
      if (!result.ok) {
        respondJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      respondJson(res, 200, { ok: true, token: result.token, user: result.user });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const token = getBearerToken(req);
    const user = authStore.getUserByToken(token);
    if (!user) {
      respondJson(res, 401, { ok: false, error: 'Session expired. Please log in again.' });
      return;
    }
    respondJson(res, 200, { ok: true, user });
    return;
  }

  if (pathname === '/api/auth/profile' && req.method === 'POST') {
    try {
      const token = getBearerToken(req);
      const body = await readJsonBody(req);
      const result = authStore.updateProfile(token, body);
      if (!result.ok) {
        respondJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      respondJson(res, 200, { ok: true, user: result.user });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = getBearerToken(req);
    authStore.logout(token);
    respondJson(res, 200, { ok: true });
    return;
  }

  // Wallet & Coin Store Endpoints
  if (pathname === '/api/wallet/catalog' && req.method === 'GET') {
    respondJson(res, 200, {
      ok: true,
      gifts: GIFT_CATALOG,
      packs: COIN_PACKS,
      demoMode: true,
    });
    return;
  }

  if (pathname === '/api/wallet/buy-coins' && req.method === 'POST') {
    try {
      const token = getBearerToken(req);
      const user = authStore.getUserByToken(token);
      if (!user) {
        respondJson(res, 401, { ok: false, error: 'Please log in to buy coins.' });
        return;
      }
      const body = await readJsonBody(req);
      const pack = COIN_PACKS.find((p) => p.id === String(body.packId || '').trim());
      if (!pack) {
        respondJson(res, 400, { ok: false, error: 'Unknown coin pack.' });
        return;
      }
      const result = authStore.creditCoins(user.id, pack.coins, {
        reason: 'purchase_demo',
        ref: pack.id,
      });
      if (!result.ok) {
        respondJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      const wsEntry = clients.get(user.id);
      if (wsEntry) sendJson(wsEntry.ws, { type: 'wallet_update', user: result.user });
      respondJson(res, 200, {
        ok: true,
        pack,
        user: result.user,
        demoMode: true,
      });
    } catch (err) {
      respondJson(res, 400, { ok: false, error: err.message || 'Invalid request.' });
    }
    return;
  }

  if (pathname === '/api/wallet/daily-bonus' && req.method === 'POST') {
    const token = getBearerToken(req);
    const user = authStore.getUserByToken(token);
    if (!user) {
      respondJson(res, 401, { ok: false, error: 'Please log in to claim bonus coins.' });
      return;
    }
    const result = authStore.claimDailyBonus(user.id, 50);
    if (!result.ok) {
      respondJson(res, result.status, { ok: false, error: result.error });
      return;
    }
    const wsEntry = clients.get(user.id);
    if (wsEntry) sendJson(wsEntry.ws, { type: 'wallet_update', user: result.user });
    respondJson(res, 200, { ok: true, amount: result.amount, user: result.user });
    return;
  }

  serveStaticFile(req, res);
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let clientId = crypto.randomUUID();
  let registered = false;

  const entry = {
    ws,
    profile: { name: 'Player', avatarId: 0, equippedFrame: 'none', isVip: false },
    isAlive: true,
  };
  clients.set(clientId, entry);

  ws.on('pong', () => {
    entry.isAlive = true;
  });

  sendJson(ws, {
    type: 'welcome',
    clientId,
    rooms: roomManager.getPublicRooms(),
    stats: roomManager.getStats(),
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      sendJson(ws, { type: 'error', message: 'Invalid JSON payload.' });
      return;
    }

    const { type } = msg;

    switch (type) {
      case 'hello': {
        const authedUser = msg.token ? authStore.getUserByToken(msg.token) : null;
        if (authedUser) {
          if (authedUser.id !== clientId) {
            clients.delete(clientId);
            clientId = authedUser.id;
            clients.set(clientId, entry);
          }
          entry.userId = authedUser.id;
          entry.profile = {
            name: authedUser.name,
            avatarId: authedUser.avatarId,
            equippedFrame: authedUser.equippedFrame || 'none',
            isVip: Boolean(authedUser.isVip),
          };
        } else {
          if (msg.clientId && typeof msg.clientId === 'string' && msg.clientId.length <= 80) {
            if (msg.clientId !== clientId) {
              clients.delete(clientId);
              clientId = msg.clientId;
              clients.set(clientId, entry);
            }
          }
          entry.profile = {
            name: msg.name || entry.profile.name,
            avatarId: msg.avatarId ?? entry.profile.avatarId,
            equippedFrame: entry.profile.equippedFrame || 'none',
            isVip: Boolean(entry.profile.isVip),
          };
        }
        registered = true;
        roomManager.updateProfile(clientId, entry.profile);

        // If client is already in a room (reconnect), push it right back
        const existingCode = roomManager.clientToRoom.get(clientId);
        const existingRoom = existingCode ? roomManager.rooms.get(existingCode) : null;
        if (existingRoom) {
          roomManager.joinRoom(clientId, entry.profile, existingCode);
        }

        sendJson(ws, {
          type: 'welcome',
          clientId,
          user: authedUser || null,
          rooms: roomManager.getPublicRooms(),
          stats: roomManager.getStats(),
        });
        break;
      }

      case 'update_profile': {
        entry.profile = {
          ...entry.profile,
          name: msg.name || entry.profile.name,
          avatarId: msg.avatarId ?? entry.profile.avatarId,
        };
        roomManager.updateProfile(clientId, entry.profile);
        break;
      }

      case 'list_rooms': {
        sendJson(ws, {
          type: 'public_rooms',
          rooms: roomManager.getPublicRooms(),
          stats: roomManager.getStats(),
        });
        break;
      }

      case 'create_room': {
        const profile = msg.profile || {};
        entry.profile = {
          ...entry.profile,
          ...(profile.name ? { name: profile.name } : {}),
          ...(profile.avatarId !== undefined ? { avatarId: profile.avatarId } : {}),
        };
        const result = roomManager.createRoom(clientId, entry.profile, {
          isPublic: msg.isPublic !== false,
          title: msg.title,
          gameType: msg.gameType,
        });
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        else sendJson(ws, { type: 'room_joined', room: result.room });
        break;
      }

      case 'join_room': {
        const profile = msg.profile || {};
        entry.profile = {
          ...entry.profile,
          ...(profile.name ? { name: profile.name } : {}),
          ...(profile.avatarId !== undefined ? { avatarId: profile.avatarId } : {}),
        };
        const result = roomManager.joinRoom(clientId, entry.profile, msg.code);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        else sendJson(ws, { type: 'room_joined', room: result.room });
        break;
      }

      case 'quick_match': {
        const profile = msg.profile || {};
        entry.profile = {
          ...entry.profile,
          ...(profile.name ? { name: profile.name } : {}),
          ...(profile.avatarId !== undefined ? { avatarId: profile.avatarId } : {}),
        };
        const result = roomManager.quickMatch(clientId, entry.profile, {
          gameType: msg.gameType,
        });
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        else sendJson(ws, { type: 'room_joined', room: result.room });
        break;
      }

      case 'set_game_type': {
        const result = roomManager.setGameType(clientId, msg.gameType);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'return_to_lobby': {
        const result = roomManager.returnToLobby(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'leave_room': {
        roomManager.leaveCurrentRoom(clientId);
        sendJson(ws, {
          type: 'room_left',
          rooms: roomManager.getPublicRooms(),
          stats: roomManager.getStats(),
        });
        schedulePublicRoomsBroadcast();
        break;
      }

      case 'toggle_ready': {
        const result = roomManager.toggleReady(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'swap_sides': {
        const result = roomManager.swapSides(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'start_game': {
        const result = roomManager.startGame(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'move': {
        const result = roomManager.makeMove(clientId, Number(msg.index));
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'draw_stroke': {
        const result = roomManager.addDrawStroke(clientId, msg.stroke);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'draw_clear': {
        const result = roomManager.clearDrawCanvas(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'draw_undo': {
        const result = roomManager.undoDrawStroke(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'rps_pick': {
        const result = roomManager.makeRpsPick(clientId, msg.pick);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'quiz_answer': {
        const result = roomManager.submitQuizAnswer(clientId, msg.index);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'candy_score': {
        const result = roomManager.updateCandyScore(clientId, msg.score, msg.combo);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'rematch': {
        const result = roomManager.requestRematch(clientId);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'chat': {
        const result = roomManager.sendChat(clientId, msg.text);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'reaction': {
        const result = roomManager.sendReaction(clientId, msg.emoji);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'send_gift': {
        const giftInfo = GIFT_CATALOG.find((g) => g.id === String(msg.giftId || '').trim());
        const toId = String(msg.toId || '').trim();
        if (!giftInfo) {
          sendJson(ws, { type: 'error', message: 'Unknown gift.' });
          break;
        }
        if (!toId || !roomManager.areInSameRoom(clientId, toId)) {
          sendJson(ws, { type: 'error', message: 'Recipient is not in this room.' });
          break;
        }
        if (toId === clientId) {
          sendJson(ws, { type: 'error', message: 'Pick another player to send a gift!' });
          break;
        }
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in with a Milo account to send gifts.' });
          break;
        }
        const tx = authStore.transferCoins(entry.userId, toId, giftInfo.cost, {
          giftId: giftInfo.id,
          giftName: giftInfo.name,
        });
        if (!tx.ok) {
          sendJson(ws, { type: 'error', message: tx.error });
          break;
        }
        sendJson(ws, { type: 'wallet_update', user: tx.sender });
        if (tx.recipient) {
          const recipientEntry = clients.get(toId);
          if (recipientEntry) sendJson(recipientEntry.ws, { type: 'wallet_update', user: tx.recipient });
        }
        const announced = roomManager.announceGift(clientId, toId, giftInfo);
        if (!announced.ok) sendJson(ws, { type: 'error', message: announced.error });
        break;
      }

      case 'buy_coins': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to buy coins.' });
          break;
        }
        const pack = COIN_PACKS.find((p) => p.id === String(msg.packId || '').trim());
        if (!pack) {
          sendJson(ws, { type: 'error', message: 'Unknown coin pack.' });
          break;
        }
        const res = authStore.creditCoins(entry.userId, pack.coins, {
          reason: 'purchase_demo',
          ref: pack.id,
        });
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        sendJson(ws, { type: 'wallet_update', user: res.user, purchasedCoins: pack.coins });
        break;
      }

      case 'claim_daily_bonus': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to claim bonus coins.' });
          break;
        }
        const res = authStore.claimDailyBonus(entry.userId, 50);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        sendJson(ws, { type: 'wallet_update', user: res.user, purchasedCoins: res.amount });
        break;
      }

      case 'toggle_mic': {
        const result = roomManager.toggleMic(clientId, msg.micOn);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'voice_signal': {
        const targetId = String(msg.to || '').trim();
        const signalType = String(msg.signalType || '').trim();
        if (!targetId || !['offer', 'answer', 'ice', 'join', 'leave'].includes(signalType)) {
          break;
        }
        if (!roomManager.areInSameRoom(clientId, targetId)) {
          break;
        }
        const targetEntry = clients.get(targetId);
        if (targetEntry) {
          sendJson(targetEntry.ws, {
            type: 'voice_signal',
            from: clientId,
            signalType,
            data: msg.data || null,
          });
        }
        break;
      }

      case 'leaderboard': {
        const sortBy = String(msg.by || 'wins');
        const limit = Number(msg.limit || 20);
        sendJson(ws, {
          type: 'leaderboard',
          sortBy,
          leaderboard: authStore.getLeaderboard(limit, sortBy),
        });
        break;
      }

      case 'buy_frame': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to unlock frames.' });
          break;
        }
        const frame = FRAME_CATALOG.find((f) => f.id === String(msg.frameId || '').trim());
        if (!frame) {
          sendJson(ws, { type: 'error', message: 'Unknown frame.' });
          break;
        }
        const res = authStore.buyFrame(entry.userId, frame);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        entry.profile.equippedFrame = res.user.equippedFrame;
        entry.profile.isVip = res.user.isVip;
        roomManager.updateProfile(clientId, entry.profile);
        sendJson(ws, { type: 'wallet_update', user: res.user, frameUnlocked: frame.id });
        break;
      }

      case 'equip_frame': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to equip frames.' });
          break;
        }
        const res = authStore.equipFrame(entry.userId, msg.frameId);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        entry.profile.equippedFrame = res.user.equippedFrame;
        roomManager.updateProfile(clientId, entry.profile);
        sendJson(ws, { type: 'wallet_update', user: res.user });
        break;
      }

      case 'list_friends': {
        if (!entry.userId) {
          sendJson(ws, { type: 'friends_list', friends: [] });
          break;
        }
        sendJson(ws, {
          type: 'friends_list',
          friends: getFriendsForUser(entry.userId),
        });
        break;
      }

      case 'add_friend': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to add friends.' });
          break;
        }
        const res = authStore.addFriend(entry.userId, msg.username);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        pushFriendsList(entry.userId);
        if (res.friend?.id) pushFriendsList(res.friend.id);
        sendJson(ws, { type: 'wallet_update', user: res.user });
        break;
      }

      case 'remove_friend': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to manage friends.' });
          break;
        }
        const friendId = String(msg.friendId || '').trim();
        const res = authStore.removeFriend(entry.userId, friendId);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        pushFriendsList(entry.userId);
        if (friendId) pushFriendsList(friendId);
        sendJson(ws, { type: 'wallet_update', user: res.user });
        break;
      }

      case 'invite_friend': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to invite friends.' });
          break;
        }
        const friendId = String(msg.friendId || '').trim();
        const info = roomManager.getUserRoomInfo(clientId);
        if (!info) {
          sendJson(ws, { type: 'error', message: 'Join or create a room first to invite friends.' });
          break;
        }
        const target = clients.get(friendId);
        if (!target) {
          sendJson(ws, { type: 'error', message: 'Your friend is currently offline.' });
          break;
        }
        sendJson(target.ws, {
          type: 'room_invite',
          invite: {
            fromId: clientId,
            fromName: entry.profile.name,
            fromAvatarId: entry.profile.avatarId,
            fromFrame: entry.profile.equippedFrame || 'none',
            fromVip: Boolean(entry.profile.isVip),
            roomCode: info.code,
            gameType: info.gameType,
            timestamp: Date.now(),
          },
        });
        sendJson(ws, { type: 'invite_sent', friendId, roomCode: info.code });
        break;
      }

      case 'speaking': {
        const room = roomManager.getRoomByClient ? roomManager.getRoomByClient(clientId) : roomManager._getRoomByClient(clientId);
        if (!room) break;
        const speaking = Boolean(msg.speaking);
        const memberIds = [
          ...room.players.map((p) => p.id),
          ...room.spectators.map((s) => s.id),
        ];
        for (const id of memberIds) {
          const target = clients.get(id);
          if (target) {
            sendJson(target.ws, { type: 'speaking', from: clientId, speaking });
          }
        }
        break;
      }

      case 'connect4_drop': {
        const result = roomManager.dropConnect4(clientId, Number(msg.col));
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'scramble_guess': {
        const result = roomManager.submitScrambleGuess(clientId, msg.guess);
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        else if (!result.correct) sendJson(ws, { type: 'scramble_wrong', guess: String(msg.guess || '').trim() });
        break;
      }

      case 'carrom_shot': {
        const result = roomManager.shootCarrom(clientId, {
          strikerX: msg.strikerX,
          vx: msg.vx,
          vy: msg.vy,
        });
        if (!result.ok) sendJson(ws, { type: 'error', message: result.error });
        break;
      }

      case 'get_profile': {
        const targetId = String(msg.userId || '').trim();
        const profile = authStore.getPublicProfileById(targetId, entry.userId || clientId, getUserPresence);
        if (!profile) {
          sendJson(ws, { type: 'error', message: 'Player profile not found.' });
        } else {
          sendJson(ws, { type: 'player_profile', profile });
        }
        break;
      }

      case 'search_users': {
        const users = authStore.searchUsers(
          msg.query || '',
          entry.userId || clientId,
          Number(msg.limit || 20),
          getUserPresence
        );
        sendJson(ws, { type: 'user_search_results', query: String(msg.query || ''), users });
        break;
      }

      case 'add_friend_by_id': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to add friends.' });
          break;
        }
        const targetId = String(msg.friendId || '').trim();
        const res = authStore.addFriendById(entry.userId, targetId);
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        pushFriendsList(entry.userId);
        if (targetId) pushFriendsList(targetId);
        sendJson(ws, { type: 'wallet_update', user: res.user });
        const updatedProfile = authStore.getPublicProfileById(targetId, entry.userId, getUserPresence);
        if (updatedProfile) sendJson(ws, { type: 'player_profile', profile: updatedProfile });
        sendJson(ws, { type: 'friend_added', friendName: res.friend?.name || 'Friend' });
        break;
      }

      case 'list_global_chat': {
        sendJson(ws, {
          type: 'global_chat_history',
          messages: chatStore.getGlobalHistory(60),
        });
        break;
      }

      case 'send_global_chat': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to chat.' });
          break;
        }
        const res = chatStore.addGlobalMessage({
          senderId: entry.userId,
          senderName: entry.profile.name,
          avatarId: entry.profile.avatarId,
          equippedFrame: entry.profile.equippedFrame || 'none',
          isVip: Boolean(entry.profile.isVip),
          text: msg.text,
        });
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        for (const c of clients.values()) {
          sendJson(c.ws, { type: 'global_chat', message: res.message });
        }
        break;
      }

      case 'list_dms': {
        if (!entry.userId) {
          sendJson(ws, { type: 'dm_conversations', conversations: [] });
          break;
        }
        sendJson(ws, {
          type: 'dm_conversations',
          conversations: getConversationsFor(entry.userId),
        });
        break;
      }

      case 'get_dm_history': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to view messages.' });
          break;
        }
        const peerId = String(msg.peerId || '').trim();
        const messages = chatStore.getDirectHistory(entry.userId, peerId, 80);
        sendJson(ws, { type: 'dm_history', peerId, messages });
        const seenRes = chatStore.markThreadSeen(entry.userId, peerId);
        if (seenRes.updated > 0) {
          const peerEntry = clients.get(peerId);
          if (peerEntry) {
            sendJson(peerEntry.ws, {
              type: 'dm_seen',
              peerId: entry.userId,
              seenAt: seenRes.seenAt,
            });
          }
          sendJson(ws, {
            type: 'dm_conversations',
            conversations: getConversationsFor(entry.userId),
          });
        }
        break;
      }

      case 'mark_dm_seen': {
        if (!entry.userId) break;
        const peerId = String(msg.peerId || '').trim();
        if (!peerId) break;
        const seenRes = chatStore.markThreadSeen(entry.userId, peerId);
        if (seenRes.updated > 0) {
          const peerEntry = clients.get(peerId);
          if (peerEntry) {
            sendJson(peerEntry.ws, {
              type: 'dm_seen',
              peerId: entry.userId,
              seenAt: seenRes.seenAt,
            });
          }
          sendJson(ws, {
            type: 'dm_conversations',
            conversations: getConversationsFor(entry.userId),
          });
        }
        break;
      }

      case 'send_dm': {
        if (!entry.userId) {
          sendJson(ws, { type: 'error', message: 'Please log in to send messages.' });
          break;
        }
        const toId = String(msg.toId || '').trim();
        const res = chatStore.addDirectMessage({
          fromId: entry.userId,
          fromName: entry.profile.name,
          fromAvatarId: entry.profile.avatarId,
          fromFrame: entry.profile.equippedFrame || 'none',
          fromVip: Boolean(entry.profile.isVip),
          toId,
          text: msg.text,
        });
        if (!res.ok) {
          sendJson(ws, { type: 'error', message: res.error });
          break;
        }
        // Echo to sender & push live to recipient
        sendJson(ws, { type: 'dm_message', peerId: toId, message: res.message });
        sendJson(ws, {
          type: 'dm_conversations',
          conversations: getConversationsFor(entry.userId),
        });
        const target = clients.get(toId);
        if (target) {
          sendJson(target.ws, { type: 'dm_message', peerId: entry.userId, message: res.message });
          sendJson(target.ws, {
            type: 'dm_conversations',
            conversations: getConversationsFor(toId),
          });
        }
        break;
      }

      case 'ping': {
        sendJson(ws, { type: 'pong', clientTs: msg.ts, ts: Date.now() });
        break;
      }

      default:
        sendJson(ws, { type: 'error', message: `Unknown action: ${type}` });
    }
  });

  ws.on('close', () => {
    const active = clients.get(clientId);
    if (active && active.ws === ws) {
      clients.delete(clientId);
      if (registered) {
        roomManager.handleDisconnect(clientId);
      } else {
        roomManager.leaveCurrentRoom(clientId);
      }
      schedulePublicRoomsBroadcast();
    }
  });

  ws.on('error', () => {
    // Error is followed by close event
  });
});

const heartbeat = setInterval(() => {
  for (const [id, entry] of clients.entries()) {
    if (!entry.isAlive) {
      entry.ws.terminate();
      clients.delete(id);
      roomManager.handleDisconnect(id);
      continue;
    }
    entry.isAlive = false;
    entry.ws.ping();
  }
}, 25000);
if (heartbeat.unref) heartbeat.unref();

async function initStorage() {
  if (!MONGODB_URI) {
    storageMode = 'json';
    return;
  }

  const store = new MongoStore({ uri: MONGODB_URI, dbName: MONGODB_DB_NAME });
  await store.connect();

  const authData = await store.loadAuthState();
  const chatData = await store.loadChatState();

  // One-time safe migration from local JSON if MongoDB is brand new
  let migratedUsers = false;
  if (authData.users.length === 0 && fs.existsSync(DATA_FILE)) {
    try {
      const localAuth = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (Array.isArray(localAuth.users) && localAuth.users.length > 0) {
        authData.users = localAuth.users;
        authData.sessions = localAuth.sessions && typeof localAuth.sessions === 'object' ? localAuth.sessions : {};
        migratedUsers = true;
      }
    } catch {
      // Ignore unreadable local file during migration
    }
  }

  let migratedChats = false;
  if (
    chatData.globalMessages.length === 0 &&
    Object.keys(chatData.dmThreads).length === 0 &&
    fs.existsSync(CHAT_FILE)
  ) {
    try {
      const localChats = JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8'));
      const hasGlobal = Array.isArray(localChats.globalMessages) && localChats.globalMessages.length > 0;
      const hasDms = localChats.dmThreads && typeof localChats.dmThreads === 'object' && Object.keys(localChats.dmThreads).length > 0;
      if (hasGlobal || hasDms) {
        chatData.globalMessages = hasGlobal ? localChats.globalMessages : [];
        chatData.dmThreads = hasDms ? localChats.dmThreads : {};
        migratedChats = true;
      }
    } catch {
      // Ignore unreadable local file during migration
    }
  }

  authStore.hydrate(authData);
  chatStore.hydrate(chatData);
  if (migratedUsers) {
    await store.saveAuthState(authStore.users, authStore.sessions);
    console.log(`[milo-server] Migrated ${authStore.users.length} user(s) from ${DATA_FILE} to MongoDB.`);
  }
  if (migratedChats) {
    await store.saveChatState(chatStore.globalMessages, chatStore.dmThreads);
    console.log(`[milo-server] Migrated chat history from ${CHAT_FILE} to MongoDB.`);
  }

  authStore.setPersistence({
    onSave: (users, sessions) => store.saveAuthState(users, sessions),
    disableFileSave: true,
  });
  chatStore.setPersistence({
    onSave: (globalMessages, dmThreads) => store.saveChatState(globalMessages, dmThreads),
    disableFileSave: true,
  });

  mongoStore = store;
  storageMode = 'mongodb';
}

async function startServer() {
  try {
    await initStorage();
  } catch (err) {
    console.error('[milo-server] Failed to initialize MongoDB storage:', err?.message || err);
    process.exit(1);
  }

  server.listen(PORT, HOST, () => {
    console.log(`Milo server listening on http://${HOST}:${PORT} (WebSocket at /ws)`);
    if (storageMode === 'mongodb' && mongoStore) {
      console.log(`Storage: MongoDB (db: ${mongoStore.dbName}) | Loaded users: ${authStore.users.length} | Static dir: ${STATIC_DIR}`);
    } else {
      console.log(`Storage: JSON file (${DATA_FILE}) | Static dir: ${STATIC_DIR}`);
    }
    console.log(`CORS origin: ${CORS_ORIGIN} | Turn timer: ${TURN_DURATION_MS}ms`);
  });
}

startServer();

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(heartbeat);
  clearInterval(rateCleanup);
  roomManager.dispose();
  if (mongoStore) {
    try {
      await mongoStore.close();
    } catch (err) {
      console.error('[milo-server] Error closing MongoDB:', err?.message || err);
    }
  }
  wss.close(() => server.close(() => process.exit(0)));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (reason) => {
  console.error('[milo-server] Unhandled promise rejection:', reason);
});
