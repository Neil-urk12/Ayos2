# Ayos API

The backend for the resident app and the staff dashboard: Hono on Cloudflare Workers, Drizzle on
Turso (SQLite), and Better Auth for accounts. It replaces Firebase in phases: the dashboard
uses it, except for deciding on duplicates and saving settings, and the app still uses Firebase.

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
nothing, and logs that a reset was requested.

## Deploying

Use a separate Turso database for production. Put every value from `.env.example` in
`.env.production`, which git ignores, with that database's address and token and a new secret. The
`:prod` scripts read that file; the plain ones always use `.env`. The bucket needs R2 turned on for
your account: in the Cloudflare dashboard, open R2 and complete the checkout. The first time:

```sh
pnpm db:migrate:prod   # create the tables
pnpm seed:prod         # add the safety tips and default priority settings
pnpm exec cf auth login
pnpm exec cf r2 buckets create --name ayos-photos --location-hint apac
pnpm exec cf queues create --queue-name ayos-jobs
pnpm exec cf queues create --queue-name ayos-notifications
pnpm exec cf deploy --secrets-file .env.production
```

Then make the first admin. Until the app uses this API, sign up by sending a POST
to `/api/auth/sign-up/email` with a JSON body holding `email`, `password`, `name` and `lgu`. After
that:

```sh
pnpm set-role:prod you@lgu.gov.ph admin
```

For later deploys, run `pnpm db:migrate:prod` first if there are new migrations, then
`pnpm exec cf deploy`.

The dashboard and the API must share a site, or browsers won't send the sign-in cookie: either both
on the same account's `workers.dev`, or both under one domain of your own. A dashboard on Firebase
Hosting can't sign in to a deployed API.

Leave the bucket private, without an `r2.dev` address or a domain of its own: the API is what makes
sure a photo can only be shown as an image.

Use the Workers Paid plan. Hashing a password takes around 100 ms of CPU, and the free plan stops
a request at 10 ms.
