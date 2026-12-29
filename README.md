# Ayos

Community issue reporting. Residents report local problems from the mobile app and track them on a map. Staff review reports and merge duplicates from the web dashboard.

## Structure

| Path          | What                                                    |
| ------------- | ------------------------------------------------------- |
| `apps/mobile` | Resident app: Expo + Expo Router (React Native)         |
| `apps/web`    | Staff dashboard: SvelteKit                              |
| `apps/api`    | New backend: Hono on Cloudflare Workers, Drizzle, Turso |
| `firebase`    | Firestore and Storage security rules, Firestore indexes |

The backend is moving from Firebase (Auth, Firestore, Storage) to `apps/api`, see
[its README](apps/api/README.md). The dashboard uses the API. The mobile app uses it for accounts,
safety tips and notifications. Its reports still use Firebase, which doesn't know the API's accounts,
so until they are moved too, nobody can see or send reports in the app.

The API and the dashboard are deployed together, on one address: see
[Deploying](apps/api/README.md#deploying).

## Setup

Requires Node and pnpm.

```bash
pnpm install
cp apps/mobile/.env.example apps/mobile/.env.local   # the API's address, and your Firebase web app config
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

Rules and indexes are configured in `firebase.json`. With the Firebase CLI:

```bash
firebase emulators:start                    # local Auth, Firestore, Storage + UI
firebase deploy --only firestore,storage    # deploy rules and indexes
```

Deploy rules before releasing app builds that need them: a Firestore listener the old rules
refuse stops for good (for example, the mobile app's `settings/priority` radius read).
