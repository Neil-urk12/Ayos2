# Ayos

Community issue reporting. Residents report local problems from the mobile app and track them on a map. Staff review reports and merge duplicates from the web dashboard.

## Structure

| Path          | What                                                    |
| ------------- | ------------------------------------------------------- |
| `apps/mobile` | Resident app: Expo + Expo Router (React Native)         |
| `apps/web`    | Staff dashboard: SvelteKit                              |
| `apps/api`    | Backend: Hono on Cloudflare Workers, Drizzle, Turso     |
| `firebase`    | Firestore and Storage security rules, Firestore indexes |

The app and the dashboard use the API in `apps/api`, see [its README](apps/api/README.md). It replaced
Firebase (Auth, Firestore, Storage). What's left of that, such as `firebase` and `functions`, isn't
used any more and will be removed. Only push notifications on Android still need a Firebase project.

The API and the dashboard are deployed together, on one address: see
[Deploying](apps/api/README.md#deploying).

## Setup

Requires Node and pnpm.

```bash
pnpm install
cp apps/mobile/.env.example apps/mobile/.env.local   # the API's address, and a Mapbox token for the maps
cp apps/web/.env.example apps/web/.env               # the API's address
```

The API needs a database and a secret first: see its README. Run `pnpm api` and `pnpm web` together
to use the dashboard. The app needs a development build, and a phone needs a way to reach the API on
your computer: see [its README](apps/mobile/README.md).

## Scripts

Run from the repo root:

```bash
pnpm mobile      # start the Expo dev server
pnpm web         # start the SvelteKit dev server
pnpm api         # start the API dev server
pnpm lint        # lint all apps
pnpm fmt         # format with oxfmt (fmt:check to verify)
```

## Firebase

Neither app uses these any more. Rules and indexes are configured in `firebase.json`. With the Firebase CLI:

```bash
firebase emulators:start                    # local Auth, Firestore, Storage + UI
firebase deploy --only firestore,storage    # deploy rules and indexes
```
