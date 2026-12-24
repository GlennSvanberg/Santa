# Santa Radar

North Pole radar for Christmas Eve — `santa.glennsvanberg.se`.

The kid screen at `/` shows a shared live Santa signal. The radar is always on. While the parent has not started the real ramp, every device shares the same ambient teaser blips. The parent panel at `/admin` starts an automatic climb from a quiet scan up to 100%.

## Local

```bash
cp .env.example .env
# Fill in ADMIN_PASSWORD and SESSION_SECRET in .env
npm install
npm run dev
```

The API and Vite run together. Open `http://localhost:5173` for the kid screen and `http://localhost:5173/admin` for the panel.

Local production:

```bash
npm run build
ADMIN_PASSWORD='change-me' SESSION_SECRET='change-me-too' npm start
```

The server listens on `0.0.0.0:3000`.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Yes in production | Password/PIN for `/admin`. Never hardcode it in source. |
| `SESSION_SECRET` | Yes in production | Secret for the signed session cookie. |
| `PORT` | No | Defaults to `3000`. |
| `DATA_DIR` | No | Directory for `santa.db`. Defaults to `./data` locally and `/data` in Docker. |
| `NODE_ENV` | No | Set `production` in deployment. |
| `TEASER_IDLE_MIN_MS` | No | Minimum quiet gap between ambient teasers. Default `20000`. |
| `TEASER_IDLE_MAX_MS` | No | Maximum quiet gap between ambient teasers. Default `45000`. |
| `TEASER_PULSE_MIN_MS` | No | Shortest teaser pulse. Default `5000`. |
| `TEASER_PULSE_MAX_MS` | No | Longest teaser pulse. Default `9000`. |

If `ADMIN_PASSWORD` is missing in production, the kid screen still starts, but the admin API returns a clear English error.

## Coolify / VPS

1. Create a new service from this repo (Dockerfile).
2. Add a persistent volume mounted at `/data`.
3. Set `ADMIN_PASSWORD` and `SESSION_SECRET`.
4. Expose port `3000` and point `santa.glennsvanberg.se` at the service (HTTPS).
5. Healthcheck: `GET /api/health`.

`docker compose up --build` also works. The SQLite file lives in the `santa-data` volume.

## How the signal works

SQLite stores `active`, `started_at`, `duration_ms`, and `updated_at`. The live ramp is computed from `Date.now() - started_at`, so a restart mid-ramp restores the correct level. **Start** climbs over the chosen duration (30/60/120/180 s) and holds 100% until **Stop**. **Stop** returns every kid screen to always-on ambient teaser scanning.

While `active` is false, the server broadcasts a synchronized teaser cycle on `/api/stream`: mostly `SCANNING...` at 0–10%, then a brief distant blip that swells to about 22–48% (`FAINT SIGNAL` or `NEARBY?`) and fades. Teasers never reach `VERY CLOSE` or `SANTA IS HERE!`.
