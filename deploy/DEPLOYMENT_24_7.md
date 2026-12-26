# 24/7 Cloud & Always-On Control Plane Deployment Guide

CyberVPS Space Station (`services/server.js`) requires **Node.js >= 22**, long-lived **WebSocket** upgrades (`/api/v1/relay/connect`, `/api/v1/terminal/stream`, `/api/v1/apps/stream`, `/api/v1/cyber-control/:machineId/websockify`), and **persistent disk** for state & Cyber Control media. Do not host `services/server.js` on serverless platforms (Vercel/Netlify).

---

## Option A — Linux VPS (Docker Compose + Optional Cloudflare Named Tunnel)
```bash
git clone https://github.com/cyberdrivepro/cybervps-space-station.git
cd cybervps-space-station

# Persistent Node 22 container + /app/data volume
docker compose -f deploy/compose/docker-compose.yml up -d --build

# Or with a permanent Cloudflare Named Tunnel token (Zero Trust dashboard -> Tunnels):
CLOUDFLARE_TUNNEL_TOKEN=<your_tunnel_token> \
  docker compose -f deploy/compose/docker-compose.yml --profile tunnel up -d --build
```
Check generated credentials inside persistent volume:
```bash
docker exec cybervps-space-station cat /app/data/.cybervps/.pairing.key
docker exec cybervps-space-station cat /app/data/.cybervps/.enrollment.token
```

---

## Option B — Bare Linux VPS (`systemd` + Caddy/Nginx HTTPS)
1. Install Node.js 22+ and clone repo to `/opt/cybervps-space-station`.
2. Install service & persistent directories:
```bash
sudo mkdir -p /var/lib/cybervps/data /var/lib/cybervps/keys /etc/cybervps
sudo cp deploy/systemd/cybervps-control-plane.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cybervps-control-plane
```
3. Expose over HTTPS + WebSockets via Caddy (`deploy/reverse-proxy/Caddyfile`) or Nginx (`deploy/reverse-proxy/nginx-cybervps.conf`), or connect `cloudflared tunnel run` to `http://127.0.0.1:8080`.

---

## Option C — Fly.io (Always-On Container + Persistent Volume)
```bash
fly launch --no-deploy
fly volumes create cybervps_data --size 5 -r sin
fly secrets set PAIRING_KEY="$(openssl rand -hex 24)" \
  ENROLLMENT_TOKEN="$(openssl rand -hex 24)" \
  CYBERVPS_ADMIN_PASSWORD="$(openssl rand -hex 16)"
fly deploy
```
Configuration lives in `fly.toml` (`auto_stop_machines = "off"`, `min_machines_running = 1`, volume mounted at `/app/data`).

---

## Option D — Render Blueprint (`render.yaml`)
1. Open Render -> **New +** -> **Blueprint** -> connect `https://github.com/cyberdrivepro/cybervps-space-station`.
2. `render.yaml` provisions Node 22, `/healthz` health check, `ENABLE_TUNNEL=false`, and generates `PAIRING_KEY`, `ENROLLMENT_TOKEN`, and `CYBERVPS_ADMIN_PASSWORD` in Render **Environment**.
3. Copy your `https://<service>.onrender.com` URL and connect from GitHub Pages:
   `https://cyberdrivepro.github.io/cybervps-space-station/?backend=https://<your-control-plane-url>`

---

## Tailscale / External Cyber Control Hosts (e.g. `guava.tail5131db.ts.net`)
If the Cyber Control host is only reachable over a Tailscale tailnet (`*.ts.net`), deploy Option A or Option B on a VPS or always-on host that is signed in to that same Tailscale tailnet so `services/server.js` can reach `https://<host>.ts.net` directly.
