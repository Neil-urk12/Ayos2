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
[its README](apps/api/README.md). The dashboard uses the API. The mobile app still uses
Firebase, so what residents report there doesn't show up in the dashboard.

The API and the dashboard are deployed together, on one address: see
[Deploying](apps/api/README.md#deploying).

## Setup

Requires Node and pnpm.

```bash
pnpm install
cp apps/mobile/.env.example apps/mobile/.env.local   # fill in your Firebase web app config
cp apps/web/.env.example apps/web/.env               # the API's address
```

The API needs a database and a secret first: see its README. Run `pnpm api` and `pnpm web` together
to use the dashboard.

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
