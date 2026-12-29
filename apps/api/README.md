# Ayos API

The backend for the resident app and the staff dashboard: Hono on Cloudflare Workers, Drizzle on
Turso (SQLite), and Better Auth for accounts. It replaced Firebase.

## Setup

You need Node 22.19 or later, and a Turso database: a free cloud one, or a local one from the
[Turso CLI](https://docs.turso.tech/local-development) with
`turso dev --db-file local.db --port 8090`. On Windows the CLI needs WSL, so a cloud database is
easier.

```sh
cp .env.example .env   # fill in the database address and a secret
pnpm db:migrate        # create the tables
pnpm seed              # add the safety tips and default priority settings
pnpm dev               # http://localhost:8787
```

## Scripts

Run from `apps/api`:

```sh
pnpm dev           # run locally in the Workers runtime
pnpm dev:ai        # the same, with real photo checks; see Photos
pnpm check         # generate the Env types and typecheck
pnpm lint          # oxlint
pnpm test          # tests, on a temporary database; no accounts needed
pnpm db:generate   # write a migration after changing src/db/schema.ts
pnpm db:migrate    # apply migrations to the database in .env
pnpm set-role someone@lgu.gov.ph staff   # or admin, resident; also how to make the first admin
```

## Roles

`pnpm set-role` shows the account and asks before changing it. Emails aren't verified yet, so anyone
can sign up with someone else's address: check with the person that the account is theirs first.

Everyone signs up as `resident`. `staff` can work the queue; `admin` can also change settings and
tips. Guests have no account and can only read. Routes check this with the middleware in
`src/permissions.ts`.

## Signing in

Accounts are Better Auth's, under `/api/auth`. `GET /api/me` says who's signed in.

- **Browsers** get a cookie that scripts can't read. Changes are only accepted from the API's own
  address and those in `WEB_ORIGINS`.
- **The app** gets a token in the `set-auth-token` header when it signs in or up, and sends it as
  `Authorization: Bearer`. The header is left out for browsers, and the unsigned `token` in the
  body doesn't work.

Either way it's the same session: it ends 60 days after it was last used, when the person signs out, or
at a password reset. If a staff computer is lost, `pnpm set-role someone@lgu.gov.ph resident` locks it
out at once. It stays signed in, though, so making them staff again lets it back in.

## Reports

An issue group is a lead report plus the reports staff merged into it.

| Route                                            | Who              | What it does                                                                           |
| ------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------- |
| `GET /api/reports`                               | anyone           | Open reports, newest first                                                             |
| `GET /api/reports/mine`                          | signed in        | Everything you filed or joined                                                         |
| `GET /api/reports/:id`                           | anyone           | One report, with its photos and your answer to "Is it still there?"                    |
| `POST /api/reports`                              | signed in        | File a report. The app makes the id, so it can safely send again                       |
| `PATCH /api/reports/:id`                         | its reporter     | Change the description or danger flag                                                  |
| `POST /api/reports/:id/join`                     | signed in        | "Looks the same": count yourself in                                                    |
| `POST /api/reports/:id/confirm`                  | signed in        | "Is it still there?" `{ value: 'still_there' \| 'fixed' }`                             |
| `POST /api/reports/:id/answer-fix`               | its reporters    | "Is it fixed?" `{ fixed }`; `false` reopens it                                         |
| `PUT /api/reports/:id/photos/:position`          | its reporters    | Add a photo, the JPEG as the body, at position 0, 1 or 2                               |
| `DELETE /api/reports/:id/photos/:photoId`        | its owner, staff | Delete a photo                                                                         |
| `PUT /api/reports/:id/thumbnail`                 | its reporter     | Set the small copy of their first photo, once that's uploaded                          |
| `GET /photos/:key`                               | anyone           | A photo or thumbnail                                                                   |
| `GET /api/staff/reports`                         | staff            | Every report, with the staff fields                                                    |
| `POST /api/staff/reports/:id/status`             | staff            | `{ status }` for the whole group                                                       |
| `POST /api/staff/reports/:id/severity`           | staff            | `{ severity }`, 1 to 5                                                                 |
| `POST /api/staff/reports/:id/note`               | staff            | `{ note }`: an update for everyone who reported it                                     |
| `POST /api/staff/reports/:id/remove`             | staff            | Take it down as invalid, with a `{ reason }`                                           |
| `POST /api/staff/reports/:id/restore`            | staff            | Undo that                                                                              |
| `POST /api/staff/reports/:id/keep-open`          | staff            | "Looks fixed" answers checked, `{ seen }` of them; it isn't fixed                      |
| `GET /api/staff/reports/:id/photos`              | staff            | The photos of the whole group                                                          |
| `POST /api/staff/reports/:id/photos-checked`     | staff            | Failed and timed-out photo checks in the group done by eye                             |
| `POST /api/staff/reports/:id/duplicate-decision` | staff            | Merge it into a group, or say it's a different problem or a recurrence; see Duplicates |
| `POST /api/staff/reports/:id/unmerge`            | staff            | Take `{ reportId }` out of the group again                                             |

Errors are JSON: `code` for the app to act on, and a `message` it can show.

A status change reopens a removed report, and an update to one takes the place of the reason for the
removal. So both take `removed: true` if the page shows the report as removed. If it was removed or
restored meanwhile, the API answers 409 `REMOVED` or `NOT_REMOVED` and changes nothing.

Any request can have an `X-Expected-User` header with the id of the person the page thinks is signed
in, from `/api/me`. If the session is someone else's, the API answers 409 `OTHER_USER` and does
nothing. The dashboard sends it with every change, because browser tabs share the sign-in cookie: a
change made in one tab would otherwise be recorded under whoever signed in last from another. It's
optional, never decides who the caller is, and doesn't apply to `/api/auth/*`.

## Photos

Photos are at most 675,000 bytes and thumbnails 45,000, which is what the app already shrinks them
to. The files are in a private R2 bucket under random names. `GET /photos/:key` serves them without
signing in, so anyone who has a photo's URL can open it.

Upload the reporter's first photo before its thumbnail: until the photo is saved, setting the
thumbnail answers 409 `NO_PHOTO`. Deleting the photo deletes the thumbnail too.

Sending a photo again to the same position changes nothing, so do that when the answer was lost. If
that position has another photo, the answer is 409 `PHOTO_EXISTS`.

The reporter's first photo starts the photo check (FR-15): a queue job compares it with the photos
of nearby issue groups, using EmbeddingGemma 2 on Workers AI. `analysisStatus` on the report says
how it went. It's `pending` until the check is `done`, or `failed` after 4 tries, usually within 2
minutes; `analysisError` then says why. The dashboard asks staff to look at the photos themselves
when a check failed, or has been pending for more than 5 minutes since `analysisUpdatedAt`.

`pnpm dev` keeps photos and the queue on your computer, in `.cloudflare/state`. The AI only runs on
Cloudflare, so photo checks end as `failed`. To run them for real, sign in with
`pnpm exec cf auth login` and use `pnpm dev:ai`. Cloudflare bills your account for that.

## Duplicates

The dashboard suggests duplicates; the API doesn't. `GET /api/staff/reports` has what it needs for
that: `imageScores`, how alike a report's first photo is to the most similar one in each group it
was compared with, and `notDuplicateOf`, the groups staff said it isn't a duplicate of. They're only
filled in for the reports that can be suggested a match: open, not merged, and not a recurrence.

Staff's decision is `{ groupId, decision, combinedScore }`, where the score is the one they were
shown and `decision` is one of:

- `confirmed`: merges the report, along with any merged into it, into the group. A resolved report
  can't be merged, or merged into.
- `rejected`: they're different problems, so don't suggest it again. That also counts for the group
  this one is later merged into.
- `recurrence`: a fixed problem came back.

If a colleague decided otherwise on the same pair, or marked the report as a recurrence of another
group, the API answers 409 `REVIEWED` and changes nothing. Making the same decision again is fine.

Each decision is saved in `duplicate_suggestions` for evaluating the suggestions, with the distance,
days between and photo similarity, which the API works out itself. Unmerging a report puts back the
status, note, team and verified date it had, and turns the decision into a rejection. A report that
moved along when its group was merged had no decision on the new group, so it gets a rejection
without evidence there, and the decision that first merged it stays.

## Notifications

| Route                 | Who       | What it does                                                  |
| --------------------- | --------- | ------------------------------------------------------------- |
| `PUT /api/devices`    | signed in | `{ token }`: send this phone the caller's notifications       |
| `DELETE /api/devices` | signed in | `{ token }`: stop that. Call it before signing out, not after |

`token` is the phone's Expo push token (`getExpoPushTokenAsync`), not its Firebase one. The app should
send it whenever it starts. A phone gets the notifications of whoever signed in on it last, even after
their session has expired. Each person's 10 newest phones are kept, and a password reset forgets them
all until the next sign-in.

Everyone who filed or joined a report is told when its status changes, when staff post an update, and
when it's merged into another, except for whoever made the change. A change to a group is announced
once per person, about their own report. Undoing a removal or a merge doesn't repeat the report's old
note. The texts are in `describeChange` in `src/notifications.ts`.

Once a change is saved, the API queues a job that sends the notifications through
[Expo's push service](https://docs.expo.dev/push-notifications/sending-notifications/), 100 phones at a
time. If Expo is down, the job is tried again for almost 3 hours. A status or merge that has changed
again by then isn't announced any more, because the newer change has its own notification. 15 minutes
later, a second job asks Expo whether the notifications arrived. Phones without the app are then
forgotten, and other problems are logged by their
[error code](https://docs.expo.dev/push-notifications/sending-notifications/#individual-errors), such
as `InvalidCredentials` if the Expo project isn't set up.

To set it up, upload the Firebase project's FCM V1 key to the Expo project, as described in
[Expo's guide](https://docs.expo.dev/push-notifications/fcm-credentials/). Google still delivers the
notifications on Android, so keep the Firebase project for that. Setting `EXPO_ACCESS_TOKEN` is
optional; see `.env.example`.

`pnpm dev` sends real notifications to the phones in its database.

## Settings and tips

| Route                  | Who    | What it does                                                     |
| ---------------------- | ------ | ---------------------------------------------------------------- |
| `GET /api/settings`    | anyone | Priority weights, duplicate thresholds, and `updatedAt`          |
| `PUT /api/settings`    | admin  | Replace them: every field, with the `updatedAt` you loaded       |
| `GET /api/tips`        | anyone | Safety tips by position; the app picks out the ones for each tab |
| `POST /api/tips`       | admin  | Add `{ audience, order, icon, category, title, body }`           |
| `PATCH /api/tips/:id`  | admin  | Change any of those fields                                       |
| `DELETE /api/tips/:id` | admin  | Delete it. With no tips left, the app shows its built-in ones    |

If the settings were saved again after you loaded them, `PUT` answers 409 `CHANGED` and saves
nothing: load them again first. `updatedAt` is `null` until they're saved or seeded. Send the one that
came with the values being edited: a newer one, say from polling, would hide a colleague's change.

`src/settings.ts` has the defaults and the allowed ranges. The four priority weights must add up to 1
to two decimals. `distanceWeight` and `timeWeight` must add up to exactly 1, or a match could score
above 1. A saved value that's missing or not allowed reads as its default. New settings apply to
photo checks that run from then on.

`pnpm seed` leaves changed settings and tips alone, but adds the default tips again if there are none
at all.

## Password reset

There is no email sending yet. `pnpm dev` prints reset links to the console; a deployed API sends
nothing, and logs that a reset was requested. No page takes the new password either, so "Forgot
password?" in the app only says that it isn't possible yet. It needs a domain to send email from, a
`sendResetLink` that sends it, and a page for the link, which goes to the `redirectTo` in the request.

## Deploying

One Worker serves both the API and the staff dashboard, on one address. Building the API builds the
dashboard too, set up for that address whatever `apps/web/.env` says, so `pnpm exec cf deploy` always
publishes the two together, from the code you have checked out. If either build fails, nothing is
deployed.

### The first time

Run `pnpm install` in the repo first, then everything below from `apps/api`.

**1. Accounts.** You need:

- A [Cloudflare](https://dash.cloudflare.com/sign-up) account on the Workers Paid plan. Hashing a
  password takes around 100 ms of CPU, and the free plan stops a request at 10 ms. Also turn on R2,
  which stores the photos: open R2 in the Cloudflare dashboard and complete the checkout.
- A [Turso](https://turso.tech) account, for the database.

**2. The address.** It will be `https://ayos.<your subdomain>.workers.dev`. The subdomain belongs
to your Cloudflare account: in the Cloudflare dashboard, open Workers & Pages and look for "Your
subdomain". You can change it there, but do that now rather than later. `ayos` is the Worker's
name in `cloudflare.config.ts`.

**3. The database.** Make a separate one for production, in Turso's web dashboard or with its CLI. You
need its address, which starts with `libsql://`, and a token:

```sh
turso auth login
turso db create ayos
turso db show --url ayos
turso db tokens create ayos
```

**4. The settings.** Copy `.env.example` to `.env.production`, which git ignores, and fill in:

| Name                 | Value                                                                          |
| -------------------- | ------------------------------------------------------------------------------ |
| `TURSO_DATABASE_URL` | The database's address                                                         |
| `TURSO_AUTH_TOKEN`   | Its token                                                                      |
| `BETTER_AUTH_SECRET` | A new secret, not the one in `.env`; `.env.example` has the command            |
| `BETTER_AUTH_URL`    | The address from step 2, with `https://`                                       |
| `WEB_ORIGINS`        | Delete the line: the dashboard is on the API's own address                     |
| `EXPO_ACCESS_TOKEN`  | Delete the line unless your Expo project requires a token (see `.env.example`) |

Keep a copy somewhere safe, such as a password manager. Cloudflare won't show the values again.

**5. The tables**, and the safety tips and default priority settings. The `:prod` scripts use
`.env.production`; the plain ones always use `.env`.

```sh
pnpm db:migrate:prod
pnpm seed:prod
```

**6. Photo storage and queues.** Sign in to Cloudflare, then create them:

```sh
pnpm exec cf auth login
pnpm exec cf r2 buckets create --name ayos-photos --location-hint apac
pnpm exec cf queues create --queue-name ayos-jobs
pnpm exec cf queues create --queue-name ayos-notifications
```

Leave the bucket private, without an `r2.dev` address or a domain of its own: the API is what makes
sure a photo can only be shown as an image.

**7. Deploy**, with the settings:

```sh
pnpm exec cf deploy --secrets-file .env.production
```

At the end it prints the address. If that isn't the one in `BETTER_AUTH_URL`, nobody can sign in:
correct it in `.env.production` and run the command again.

**8. The first admin.** Sign up in the app, or with a request like this one (on Windows, use Git Bash).
Then give the account its role:

```sh
curl https://ayos.<your subdomain>.workers.dev/api/auth/sign-up/email \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@lgu.gov.ph","password":"at least 8 characters","name":"Your Name","lgu":"Cebu City"}'
pnpm set-role:prod you@lgu.gov.ph admin
```

**9. Check that it works.**

- `/health` on the address shows `{"ok":true}`.
- The address itself shows the dashboard, and you can sign in.
- Reloading the page on All reports shows All reports again.
- Saving the priority weights works.

If something doesn't, `pnpm exec cf observability tail --worker ayos` shows what the API logs
while you try again.

### After that

```sh
pnpm install           # from the repo root, if packages have changed
pnpm db:migrate:prod   # if there are new migrations
pnpm exec cf deploy
```

The Worker keeps its settings. To change one, edit `.env.production` and add
`--secrets-file .env.production` to the deploy.

The app has the API's address built in: see [its README](../mobile/README.md#reaching-the-api). Phones
update when people do, so keep the API working with older versions of the app.

Someone who has the dashboard open keeps the version they have until they reload it, or go to a page
that has changed since, which loads the new version by itself.
