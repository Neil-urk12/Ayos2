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

## Password reset

There is no email sending yet. `pnpm dev` prints reset links to the console; a deployed API sends
nothing, and logs that a reset was requested.

## Deploying

Put the production values from `.env.example` in `.env.production`, which git ignores, then:

```sh
pnpm exec cf auth login
pnpm exec cf deploy --secrets-file .env.production   # later deploys: pnpm exec cf deploy
```

The dashboard and the API must share a site, or browsers won't send the sign-in cookie: either both
on the same account's `workers.dev`, or both under one domain of your own. A dashboard on Firebase
Hosting can't sign in to a deployed API.

Use the Workers Paid plan. Hashing a password takes around 100 ms of CPU, and the free plan stops
a request at 10 ms.
