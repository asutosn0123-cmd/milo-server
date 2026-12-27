# Milo Backend Server

Real-time multiplayer **party game room server** + **auth, friends, shop, gifting & leaderboard API** for the **Milo** mobile/web app.

## Stack & Features
- Node.js `>=18` (zero framework bloat — only `ws` dependency)
- **8 Live Party Games**: Tic-Tac-Toe, Draw & Guess, Rock Paper Scissors, Trivia Race, Candy Match (2-Min Battle), Connect 4 (7×6), Word Scramble, and Carrom Board (2D physics)
- **Auth (required)**: `scrypt` password hashing with per-user random salt + SHA-256 hashed session tokens stored atomically in `DATA_FILE` (`./data/users.json`)
- **Friends & Direct Invites**: Mutual add/remove by username, live `in_room` / `online` / `offline` presence, real-time room invite push
- **Shop, Avatar Frames & VIP**: Coin Store packs (Test/Demo Mode), 24h daily bonus, 6 gifts with per-gift tracking (`giftCounts`), 7 avatar frames including **VIP Gold** (`isVip: true`)
- **Leaderboard**: Tabbed rankings by `wins`, `coins`, or `gifts`
- **Voice Chat Signaling**: WebRTC `voice_signal` relay + animated `speaking` indicator broadcast
- **Live Ping**: `ping` / `pong` echoes `clientTs` for RTT ms display in rooms
- **Rate limiting**: per-IP sliding 60s window on `/api/auth/signup` and `/api/auth/login`

---

## 1. Quick Start (Local / Same Wi-Fi)

```bash
cp .env.example .env   # optional — sensible defaults apply automatically
chmod +x start.sh
./start.sh
```
Or manually:
```bash
npm install
npm start
```

Verify health:
```bash
curl http://localhost:3001/health
```

Connect from the Milo APK:
- **Android Emulator**: `ws://10.0.2.2:3001/ws`
- **Physical phone (same Wi-Fi)**: `ws://<YOUR-PC-LAN-IP>:3001/ws` (open TCP port `3001` in firewall)

---

## 2. Docker Deployment (Recommended for VPS)

```bash
docker compose up -d --build
docker compose logs -f
```
User data is persisted in the named volume `milo_data` (`/app/data/users.json`).

Backup user data:
```bash
docker cp milo-server:/app/data/users.json ./users-backup.json
```

---

## 3. PM2 Deployment (Linux VPS without Docker)

```bash
npm ci --omit=dev
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

> **Note:** Keep `instances: 1` in PM2 because live room state is held in memory.

---

## 4. systemd + Nginx (HTTPS / WSS)

1. Copy `server/` to `/opt/milo/server` and run `npm ci --omit=dev`.
2. Install the systemd unit:
   ```bash
   sudo cp deploy/milo-server.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now milo-server
   sudo systemctl status milo-server
   ```
3. Configure Nginx using `deploy/nginx.conf.example`:
   ```bash
   sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/milo-server
   # Replace play.example.com with your domain
   sudo ln -s /etc/nginx/sites-available/milo-server /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d play.example.com
   ```
4. Point the Milo APK to `wss://play.example.com/ws`.

---

## 5. Cloud PaaS (Render + MongoDB Atlas Free)

On Render's **Free** tier, local files inside `data/` are wiped on every deploy/restart. Connect a free **MongoDB Atlas** database so accounts, coins, wins, friends, gifts, and DMs stay saved permanently:

1. Create a free **M0** cluster at https://www.mongodb.com/atlas.
2. Under **Database Access**, create a DB user & password.
3. Under **Network Access**, add `0.0.0.0/0` (allows Render's dynamic IPs to connect).
4. Click **Connect → Drivers** and copy your connection string (`mongodb+srv://...`). Append `/milo` before `?retryWrites=...` (or set `MONGODB_DB_NAME=milo`).
5. In **Render → your service → Environment**, add:
   - `MONGODB_URI` = your MongoDB Atlas connection string
   - `MONGODB_DB_NAME` = `milo` *(optional)*
6. Redeploy — check `GET /health` returns `"storage":"mongodb"`.
7. You can inspect all saved users anytime inside MongoDB Atlas → **Browse Collections → `milo` → `users`**, `sessions`, `global_messages`, `dm_threads`.

*(When `MONGODB_URI` is unset, the server falls back automatically to local JSON files at `DATA_FILE` / `CHAT_FILE`.)*

---

## 6. REST API Summary

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | — | Health check + live room/player counts |
| `GET` | `/api/rooms/public` | — | Open/watchable public rooms |
| `GET` | `/api/leaderboard?by=wins\|coins\|gifts&limit=20` | — | Top players ranked by wins, coins, or gifts received |
| `GET` | `/api/shop/catalog` | — | Avatar frames, gift catalog & coin packs |
| `POST` | `/api/shop/buy-frame` | Bearer | Purchase & equip an avatar frame (`frameId`) |
| `POST` | `/api/shop/equip-frame` | Bearer | Equip an owned avatar frame (`frameId`) |
| `GET` | `/api/wallet/catalog` | — | Gift catalog & coin packs (Demo/Test mode) |
| `POST` | `/api/wallet/buy-coins` | Bearer | Credit demo coin pack (`packId`) |
| `POST` | `/api/wallet/daily-bonus` | Bearer | Claim +50 free coins once every 24h |
| `GET` | `/api/friends` | Bearer | Mutual friends list sorted by live presence |
| `POST` | `/api/friends/add` | Bearer | Mutually add friend (`username`) |
| `POST` | `/api/friends/remove` | Bearer | Mutually remove friend (`friendId`) |
| `GET` | `/api/users/search?q=<name>` | Optional Bearer | Partial-name player search (never leaks email/hash) |
| `GET` | `/api/users/:id/profile` | Optional Bearer | Public player profile, stats, gift counts & live presence |
| `GET` | `/api/chat/global` | — | Recent global lobby chat history |
| `POST` | `/api/auth/signup` | — | Register account (`name`, `email`, `password`, `avatarId`) |
| `POST` | `/api/auth/login` | — | Login (`identifier` email or username, `password`) |
| `GET` | `/api/auth/me` | Bearer | Restore session & fetch user |
| `POST` | `/api/auth/profile` | Bearer | Update `name` / `avatarId` |
| `POST` | `/api/auth/logout` | Bearer | Revoke session token |

WebSocket endpoint: **`/ws`** (supports `hello`, `create_room`, `join_room`, `quick_match`, `move`, `draw_*`, `rps_pick`, `quiz_answer`, `candy_score`, `connect4_drop`, `scramble_guess`, `carrom_shot`, `send_gift`, `buy_coins`, `buy_frame`, `equip_frame`, `list_friends`, `add_friend`, `add_friend_by_id`, `remove_friend`, `invite_friend`, `get_profile`, `search_users`, `list_global_chat`, `send_global_chat`, `list_dms`, `get_dm_history`, `send_dm`, `mark_dm_seen`, `leaderboard`, `speaking`, `voice_signal`, `ping`).

---

## 7. Run Tests

```bash
npm test
```
