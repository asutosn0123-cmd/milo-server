# Milo Backend Server

Real-time multiplayer **Tic-Tac-Toe room server** + **authentication & stats API** for the **Milo** mobile/web app.

## Stack
- Node.js `>=18` (zero framework bloat — only `ws` dependency)
- Auth: `scrypt` password hashing with per-user random salt + SHA-256 hashed session tokens stored atomically in `DATA_FILE` (`./data/users.json`)
- Rate limiting: per-IP sliding 60s window on `/api/auth/signup` and `/api/auth/login`
- Rooms: authoritative in-memory Tic-Tac-Toe engine, 6-character room codes, 20s turn timer with auto-play, 30s reconnect grace, spectator mode, live chat, emoji reactions, mic status sync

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

## 5. Cloud PaaS (Render)

This folder includes `render.yaml`:
1. Push the `server/` directory to a GitHub repo.
2. In Render, create a **Blueprint** pointing to the repo.
3. Render automatically provisions the Node service, `/health` check, and a 1 GB persistent disk at `/var/data` (`DATA_FILE=/var/data/users.json`).
4. Set the Milo APK Server URL to `wss://<your-render-service>.onrender.com/ws`.

---

## 6. REST API Summary

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | — | Health check + live room/player counts |
| `GET` | `/api/rooms/public` | — | Open/watchable public rooms |
| `GET` | `/api/leaderboard?limit=20` | — | Top players ranked by wins then coins |
| `POST` | `/api/auth/signup` | — | Register account (`name`, `email`, `password`, `avatarId`) |
| `POST` | `/api/auth/login` | — | Login (`identifier` email or username, `password`) |
| `GET` | `/api/auth/me` | Bearer | Restore session & fetch user |
| `POST` | `/api/auth/profile` | Bearer | Update `name` / `avatarId` |
| `POST` | `/api/auth/logout` | Bearer | Revoke session token |

WebSocket endpoint: **`/ws`**.

---

## 7. Run Tests

```bash
npm test
```
