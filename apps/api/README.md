# Ayos API

The backend for the resident app and the staff dashboard: Hono on Cloudflare Workers, Drizzle on
Turso (SQLite), and Better Auth for accounts. It replaces Firebase in phases; until the dashboard
and the app have switched over, they still use Firebase.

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

| Route                                   | Who           | What it does                                                      |
| --------------------------------------- | ------------- | ----------------------------------------------------------------- |
| `GET /api/reports`                      | anyone        | Open reports, newest first                                        |
| `GET /api/reports/mine`                 | signed in     | Everything you filed or joined                                    |
| `GET /api/reports/:id`                  | anyone        | One report, with your answer to "Is it still there?"              |
| `POST /api/reports`                     | signed in     | File a report. The app makes the id, so it can safely send again  |
| `PATCH /api/reports/:id`                | its reporter  | Change the description or danger flag                             |
| `POST /api/reports/:id/join`            | signed in     | "Looks the same": count yourself in                               |
| `POST /api/reports/:id/confirm`         | signed in     | "Is it still there?" `{ value: 'still_there' \| 'fixed' }`        |
| `POST /api/reports/:id/answer-fix`      | its reporters | "Is it fixed?" `{ fixed }`; `false` reopens it                    |
| `GET /api/staff/reports`                | staff         | Every report, with the staff fields                               |
| `POST /api/staff/reports/:id/status`    | staff         | `{ status }` for the whole group                                  |
| `POST /api/staff/reports/:id/severity`  | staff         | `{ severity }`, 1 to 5                                            |
| `POST /api/staff/reports/:id/note`      | staff         | `{ note }`: an update for everyone who reported it                |
| `POST /api/staff/reports/:id/remove`    | staff         | Take it down as invalid, with a `{ reason }`                      |
| `POST /api/staff/reports/:id/restore`   | staff         | Undo that                                                         |
| `POST /api/staff/reports/:id/keep-open` | staff         | "Looks fixed" answers checked, `{ seen }` of them; it isn't fixed |

Errors are JSON: `code` for the app to act on, and a `message` it can show.

## Password reset

There is no email sending yet. `pnpm dev` prints reset links to the console; a deployed API sends
nothing, and logs that a reset was requested.

## Deploying

Use a separate Turso database for production. Put every value from `.env.example` in
`.env.production`, which git ignores, with that database's address and token and a new secret. The
`:prod` scripts read that file; the plain ones always use `.env`. The first time:

```sh
pnpm db:migrate:prod   # create the tables
pnpm seed:prod         # add the safety tips and default priority settings
pnpm exec cf auth login
pnpm exec cf deploy --secrets-file .env.production
```

Then make the first admin. Until the dashboard and the app use this API, sign up by sending a POST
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

Use the Workers Paid plan. Hashing a password takes around 100 ms of CPU, and the free plan stops
a request at 10 ms.
