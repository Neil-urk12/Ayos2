# Ayos

Community issue reporting. Residents report local problems from the mobile app and track them on a map. Staff review reports and merge duplicates from the web dashboard.

## Structure

| Path          | What                                                |
| ------------- | --------------------------------------------------- |
| `apps/mobile` | Resident app: Expo + Expo Router (React Native)     |
| `apps/web`    | Staff dashboard: SvelteKit                          |
| `apps/api`    | Backend: Hono on Cloudflare Workers, Drizzle, Turso |

The app and the dashboard get everything from the API. Each has a README with the details:
[app](apps/mobile/README.md), [dashboard](apps/web/README.md), [API](apps/api/README.md).

The API and the dashboard are deployed together, on one address: see
[Deploying](apps/api/README.md#deploying).

Notifications on Android are delivered by Google, which needs a Firebase project. Nothing else uses
Firebase. See [the app's README](apps/mobile/README.md#notifications).

## Setup

You need Node 22.19 or later, pnpm, and a Turso database: a free cloud one, or a local one. See
[the API's README](apps/api/README.md#setup).

```bash
pnpm install

cd apps/api
cp .env.example .env   # fill in the database's address and a secret
pnpm db:migrate        # create the tables
pnpm seed              # add the safety tips and default priority settings
cd ../..

cp apps/web/.env.example apps/web/.env               # the API's address
cp apps/mobile/.env.example apps/mobile/.env.local   # the API's address, and a Mapbox token for the maps
```

Then run `pnpm api` and `pnpm web` in two terminals, and open the dashboard at http://localhost:5173.
To sign in you need [a staff account](apps/web/README.md#setup). There are no reports until you file
some in the app.

The app needs a development build, and a phone needs a way to reach the API on your computer: see
[its README](apps/mobile/README.md#setup).

## Scripts

Run from the repo root:

```bash
pnpm mobile        # start the Expo dev server
pnpm web           # start the SvelteKit dev server
pnpm api           # start the API dev server
pnpm lint          # lint all apps
pnpm test:api      # test the API
pnpm test:web      # test the dashboard
pnpm test:mobile   # test the app
pnpm fmt           # format with oxfmt (fmt:check to verify)
```
