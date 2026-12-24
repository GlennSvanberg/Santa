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
| `VAPID_PUBLIC_KEY` | No | Web Push public key. Generated into `DATA_DIR/vapid.json` when omitted. |
| `VAPID_PRIVATE_KEY` | No | Web Push private key. Never log this value. |
| `VAPID_SUBJECT` | No | VAPID subject. Defaults to `mailto:admin@santa.glennsvanberg.se`. |

If `ADMIN_PASSWORD` is missing in production, the kid screen still starts, but the admin API returns a clear English error.

## Coolify / VPS

1. Create a new service from this repo (Dockerfile).
2. Add a persistent volume mounted at `/data`.
3. Set `ADMIN_PASSWORD` and `SESSION_SECRET`.
4. Expose port `3000` and point `santa.glennsvanberg.se` at the service (HTTPS).
5. Healthcheck: `GET /api/health`.

`docker compose up --build` also works. The SQLite file lives in the `santa-data` volume.

## How the signal works

SQLite stores `active`, `started_at`, `duration_ms`, `teaser_mode`, `santa_location`, and `updated_at`. The live ramp is computed from `Date.now() - started_at`, so a restart mid-ramp restores the correct level. **Start** climbs over the chosen duration (30/60/120/180 s) and holds 100% until **Stop**. **Stop** returns every kid screen to always-on ambient teaser scanning in the currently selected standby mode. The kids-facing **North Pole** / **Human World** badge is a manual admin toggle (`santa_location`) and is independent of the ramp and standby signal.

While `active` is false, the server broadcasts a synchronized teaser cycle on `/api/stream`. **Far (0–19%)** is the default calm scan: idle wobble near 0–2.8%, then a brief distant blip that swells to about 11–19% (`FAINT SIGNAL` or `NEARBY?`) and fades. **Closer (0–45%)** is the last-half-hour standby: livelier 0–8% idle and blips that peak between 18% and 45%. **High (30–60%)** is a late standby: the signal continuously breathes between 30% and 60%, with occasional surges toward 50–60% before easing back toward 30–38%. **Extra High (50–80%)** is the final standby: the same organic breathing remapped so the signal stays strictly inside 50–80%. When the displayed signal is on the upper part of the scale (`>= 65%`), the kids screen at `/` pulses a full-viewport red/gold alert flash on a 0.9s cycle; `prefers-reduced-motion: reduce` replaces that blink with a steady subtle red vignette. Kids never see which standby mode is selected. Teasers never send Web Push alerts and never reach `VERY CLOSE` or `SANTA IS HERE!`. Toggling **Santa location** to Human World also never sends Web Push; alerts still fire only on a real START that crosses 20%, or from **Send Test Alert**.

When the real ramp is active and the signal first crosses 20%, Santa Radar sends one Web Push alert per `startedAt`. Kids can tap **Notify Me** above the footer, or add the PWA to the Home Screen on iPhone. HTTPS is required for lock-screen push.
