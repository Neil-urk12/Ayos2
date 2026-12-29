# Ayos app

The resident app: Expo SDK 58 with Expo Router. Everything comes from the API in `apps/api`. See the
root `README.md` for the whole monorepo.

## Setup

Set up the API first, as in `apps/api/README.md`. Then, from `apps/mobile`:

```sh
cp .env.example .env.local   # the API's address, and a Mapbox token for the maps
npx expo run:android         # build the app and install it on a phone or emulator
```

After that, `pnpm mobile` from the repo root is enough, until a package with native code is added or
updated. `expo-secure-store` was added when accounts moved to the API, so builds from before that
don't work any more.

## Reaching the API

`EXPO_PUBLIC_API_URL` is the API's address, without a path or a slash at the end. Restart Expo after
changing it. For a local API it depends on where the app runs, because `localhost` on a phone is the
phone itself:

| The app runs on                       | `EXPO_PUBLIC_API_URL`                   | Start the API, from the repo root, with                 |
| ------------------------------------- | --------------------------------------- | ------------------------------------------------------- |
| Browser (`pnpm web`), iOS simulator   | `http://localhost:8787`                 | `pnpm api`                                              |
| Android emulator, or a phone over USB | `http://localhost:8787`                 | `pnpm api`, then `adb reverse tcp:8787 tcp:8787`        |
| A phone on the same Wi-Fi             | `http://<your computer's address>:8787` | `pnpm api --host`, which opens it to your whole network |

`adb reverse` lasts until the phone is unplugged or the emulator closes.

In a browser, the API's `WEB_ORIGINS` must have `http://localhost:8081`, as in its `.env.example`, and
you have to open the app at `localhost`, not `127.0.0.1`. A local dashboard shares the sign-in cookie
with it, so use another browser profile or a private window for one of them. Otherwise signing in to
one signs you out of the other.

Plain `http://` only works in development builds. Preview and production builds need the deployed API,
with `https://`. Set its address for each of them once, and again if it changes; it's built into the
app:

```sh
npx eas-cli@latest env:set --environment production --visibility plaintext \
  --name EXPO_PUBLIC_API_URL --value https://ayos.<your subdomain>.workers.dev
```

Deploy the API before building an app that needs its changes.

## Accounts

`src/lib/session.ts` keeps who is signed in. Use `session.request` for whatever the API wants an
account for, and `api` from `src/lib/api.ts` for the rest.

- **On a phone**, signing in returns a token. It's kept with the account in the Android Keystore or iOS
  Keychain (`expo-secure-store`), and sent as `Authorization: Bearer`. Phone requests have no cookies
  and no `Origin`.
- **In a browser**, the API's sign-in cookie does that, and the app only remembers the account.
- The app opens with the saved account, without waiting for the API. It asks the API then, and
  whenever the app comes back to the front. Only the API's answer that the session has ended signs
  someone out, not a missing connection.
- Staff and admins are sent to the dashboard, at sign-in or as soon as the app hears of their new role.
- Guests are only remembered on the phone; the API lets anyone read.
- iOS keeps the Keychain when an app is deleted, so installing it again can open it signed in.

There's no password reset yet: see [Password reset](../api/README.md#password-reset).

## Reports

`src/data/reports-feed.ts` does everything with reports, without React, so the tests can too.
`reports-store.tsx` connects it to the screens.

- **Keeping up to date.** The lists, and the report that's open, are loaded again every 30 seconds
  while the app is in front, when it comes back to the front, and after each change the person makes
  (`src/lib/poll.ts`). If that fails, what was showing stays. Nothing is kept for the next start.
- **Sending.** The app makes the report's id, and it stays the same until the report is sent. So trying
  again after an error can't file it twice. The report opens once the API has it, and its photos follow
  in the background: the first one, its thumbnail, then the others. If some fail, the report's screen
  says so, with a button to try again.
- **The report being filled in** stays while the app runs: after going back, after an error, and when
  the session ends and the same person signs in again. It's lost when the app is closed, like photos
  that weren't sent yet.
- **Already reported?** The app itself looks for reports of the same category nearby. How near is a
  setting that staff change in the dashboard.
- **Photos** are shrunk in the app to what the API accepts (`src/lib/photos.ts`).

## Notifications

Android only, in a development build or later, with `google-services.json` (see `.env.example`) and the
Expo project set up as in [the API's README](../api/README.md#notifications).

## Scripts

Run from `apps/mobile`:

```sh
pnpm start         # Expo dev server
pnpm web           # the same, in a browser: http://localhost:8081
pnpm lint          # oxlint
pnpm test          # tests, with a stand-in for the API
npx tsc --noEmit   # typecheck
```
