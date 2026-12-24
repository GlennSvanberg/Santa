# Tomteradarn

Nordpolens radar för julafton — `santa.glennsvanberg.se`.

Barnskärmen på `/` visar en gemensam tomtesignal i realtid. Föräldrapanelen på `/admin` startar en automatisk upptrappning från 0 % till 100 %.

## Lokalt

```bash
cp .env.example .env
# Fyll i ADMIN_PASSWORD och SESSION_SECRET i .env
npm install
npm run dev
```

API och Vite körs tillsammans. Öppna `http://localhost:5173` för barnskärmen och `http://localhost:5173/admin` för panelen.

Produktion lokalt:

```bash
npm run build
ADMIN_PASSWORD='byt-mig' SESSION_SECRET='byt-mig-också' npm start
```

Servern lyssnar på `0.0.0.0:3000`.

## Miljövariabler

| Variabel | Krävs | Beskrivning |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Ja i produktion | Lösenord/PIN till `/admin`. Hårdkodas aldrig i källkoden. |
| `SESSION_SECRET` | Ja i produktion | Hemlighet för signerad sessionscookie. |
| `PORT` | Nej | Standard `3000`. |
| `DATA_DIR` | Nej | Katalog för `santa.db`. Standard `./data` lokalt och `/data` i Docker. |
| `NODE_ENV` | Nej | Sätt `production` i drift. |

Om `ADMIN_PASSWORD` saknas i produktion startar barnskärmen ändå, men admin-API:t svarar med ett tydligt svenskt felmeddelande.

## Coolify / VPS

1. Skapa en ny tjänst från det här repot (Dockerfile).
2. Lägg till en persistent volym monterad på `/data`.
3. Sätt `ADMIN_PASSWORD` och `SESSION_SECRET`.
4. Exponera port `3000` och peka `santa.glennsvanberg.se` mot tjänsten (HTTPS).
5. Healthcheck: `GET /api/health`.

`docker compose up --build` fungerar också. SQLite-filen ligger i volymen `santa-data`.

## Så funkar signalen

Tillståndet sparas i SQLite som `active`, `started_at`, `duration_ms` och `updated_at`. Live-signalen räknas från `Date.now() - started_at`, så en omstart mitt i upptrappningen återställer rätt läge. **Starta** trappar upp under vald tid (30/60/120/180 s) och håller 100 % tills **Stoppa**. **Stoppa** nollställer alla barnskärmar direkt.
