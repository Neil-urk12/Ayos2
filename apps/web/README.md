# Ayos staff dashboard

SvelteKit app for LGU staff: the priority queue, duplicate review, and the priority weights
page. Built as a static single-page app (`build/`) that gets everything from the API in `apps/api`.
See the root `README.md` for the whole monorepo.

## Setup

Set up the API first, as in `apps/api/README.md`, and leave it running with `pnpm api`. Then:

```sh
cp .env.example .env   # the API's address
pnpm dev               # http://localhost:5173
```

Open it at `localhost`, not `127.0.0.1`: the API only takes sign-ins from the addresses in its
`WEB_ORIGINS`, and the browser only sends the sign-in cookie to the same site.

Staff can't sign up here. Create the account through the API, then give it a role, from `apps/api`:

```sh
curl localhost:8787/api/auth/sign-up/email -H 'Content-Type: application/json' \
  -d '{"email":"you@lgu.gov.ph","password":"at least 8 characters","name":"Your Name","lgu":"Cebu City"}'
pnpm set-role you@lgu.gov.ph staff   # or admin, who may also change the weights
```

## Scripts

Run from `apps/web`:

```sh
pnpm dev         # dev server
pnpm build       # static build into build/
pnpm check       # svelte-check
pnpm lint        # eslint
pnpm test        # tests, with a stand-in for the API
pnpm set-staff   # Firebase only: grant or revoke staff access there (scripts/set-staff.mjs)
pnpm seed        # Firebase only: seed tips and settings/priority (scripts/seed.mjs)
```

## Talking to the API

- `src/lib/api.ts` sends requests. Its errors have the API's `code` and a `message` to show.
- `staff.request` in `src/lib/state/auth.svelte.ts` is the one to use while signed in. When the
  session has ended or the person isn't staff any more, it sends them back to the sign-in page. With
  every change it says who the page thinks is signed in, so the API can refuse it if someone else
  signed in from another tab. The page then starts over for them, and says that nothing was changed.
- `src/lib/poll.ts` loads something every 30 seconds while the tab is visible. Reports, settings, the
  photos on screen and who is signed in use it.
- `reports.change` in `src/lib/state/reports.svelte.ts` saves a change to an issue group, shows what
  the API answers, and keeps a list that was loading meanwhile from undoing it. It takes one change to
  a group at a time. The actions in `src/lib/state/queue.svelte.ts` see to that, and say how it went.
  Deciding on a possible duplicate counts as a change to both groups.
- A status change or an update says whether the page shows the report as removed, so the API can refuse
  it if a colleague removed or restored the report meanwhile.
- `settings.save` in `src/lib/state/settings.svelte.ts` does the same for the priority weights and
  thresholds, which only admins can change. The form in `src/lib/state/weights.svelte.ts` remembers
  which settings it was filled from, so the API can refuse to save over a colleague's newer ones. The
  person's edits then stay in the form until they choose to see the new settings.
- If no answer comes, a change may still have been saved. Say that, not that it failed.

## Deploying

The API's Worker serves the dashboard, on the same address, so deploying the API deploys both: see
Deploying in `apps/api/README.md`. That builds the dashboard with an empty `PUBLIC_API_URL`, whatever
`.env` says. `static/_headers` has the headers its files are sent with.
