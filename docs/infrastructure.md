# Infrastructure map

How the running system is set up **now**: what exists, where each part is
configured, what differs between staging and production, and the constraints
that are easy to break. For anyone, human or agent, deciding something about
the system.

- **Not a procedure.** Standing the system up from zero is `docs/setup/`.
- **Not history.** Why a thing is the way it is: the linked issue or decision
  record.
- **Kept true by one rule: a change to infrastructure updates this file in the
  same pull request.** A fact here that the live system contradicts is a bug in
  this file; fix it when you find it.

Checked against the live system on **2026-10-02** (#524). Each section says how
it was read, so it can be read again.

## At a glance

| | Staging | Production |
|---|---|---|
| URL | `footy-trends-staging.up.railway.app` | `footy-trends.up.railway.app` |
| Deploys from | `main`, on every push that touches a watched path | `release`, after `release.yml` is green |
| Who can sign in | the addresses in `AUTH_ALLOWED_EMAILS` | any Google account |
| Google OAuth project | `footy-trends` (Testing) | `footy-trends-prod` (Published) |
| Postgres, Redis, Sentry DSN, Axiom token and dataset | its own | its own |
| Provider API keys | **shared**: one football-data key and one TASO key serve both | |
| Hourly predictions cron | none | `predictions` service |
| Database backup | none | daily, encrypted, to Backblaze B2 (*Backups*) |
| Volumes | 500 MB each | 5 GB each |

## Railway

Project `footy-trends`, workspace `Koodauspaja's projects`. Read with
`railway status --json`; variables by name with `railway variables --json`.

| Service | In | Source | Region | Configured in |
|---|---|---|---|---|
| `footy-trends` (web) | both | this repository, the environment's branch | `europe-west4` | `.railway/railway.ts`, applied per environment (`docs/setup/025`) |
| `Postgres` | both | image `postgres-ssl:18`, volume at `/var/lib/postgresql/data` | `europe-west4` | dashboard |
| `Redis` | both | image `redis:8.2.9`, volume at `/data` | `europe-west4` | dashboard. Staging's start command ends `--tcp-keepalive 0` (*Staging sleeps*) |
| `predictions` (cron) | production | this repository, `release` | `europe-west4` | dashboard (`docs/setup/024`) |

**Every service is in one region, and a new one must be put there by hand.**
Railway does not choose it: Redis ran in `sfo` until 2026-10-02, an ocean from
the app that reads it on every request, because the setup step set no region
(`docs/setup/016` does now).

### The web service

Every setting is in `.railway/railway.ts`; `tests/unit/railway-config.test.ts`
pins each value.

| Setting | Value |
|---|---|
| Before traffic | `npm run db:migrate` (migrations are forward-only: redeploying an older commit does not roll the schema back) |
| Start | `node node_modules/next/dist/bin/next start`, not `npm start`: under npm the server never received Railway's SIGTERM (#525) |
| Node | the major in `.nvmrc`, 26. Railway's builder, Railpack, reads it: its build log lists `node │ 26.x │ idiomatic-version-file`. A push changing only `.nvmrc` deploys nothing (*Redeploys on*) |
| Health check | `/api/health`, 60 s. It checks Postgres and Redis and reports the running commit |
| Restart | on failure (Railway's default, deliberately not declared), at most 3 times |
| Handover | 15 s overlap, then 10 s draining |
| Redeploys on | `src/**`, `public/**`, `drizzle/**`, `package.json`, `package-lock.json`, `next.config.ts`, `tsconfig.json`. A docs-, spec-, test- or workflow-only push deploys nothing |
| Wait for CI | production only |
| Sleeps when idle | staging: on. Production: off, by being left out of the file, which an apply enforces (below). Staging needs the three settings under *Staging sleeps* to sleep at all |

Constraints:

- **Railway never reads `.railway/railway.ts` during a deploy.** A change takes
  effect only when applied, once per environment (`docs/setup/025`).
- **A `railway.toml` on the deployed branch wins over the applied settings.**
  Railway reads the file first while it exists (a deployment's metadata says
  `configFile: /railway.toml`). `main` lost it in #523; `release` carries it
  until the release after v1.13.0, so until then production deploys with that
  file's values, `npm start` among them, whatever has been applied (#525).
- **An apply removes whatever the file does not declare.** The service's source
  and every variable are declared for that reason. **A variable added in the
  dashboard must be added to the file before the next apply**, or that apply
  deletes it. Always `railway config plan` first; stop on any deletion (#521).
- **Only `staging` and `production` evaluate by themselves.** Any other name
  throws unless `RAILWAY_NEW_ENVIRONMENT_BRANCH` names its branch, and is then
  shaped as staging (decisions/522).
- **A new environment is one command**, `npm run railway:environment`
  (`docs/setup/026`), by hand or from `railway-environment.yml`. It builds only
  into an environment that holds no service. **Two builds of one service at
  once collide in its build cache**: the command waits for the deploy that
  applying the web service starts, which fails for want of its variables,
  before it starts its own. Its databases come from
  `.railway/databases.ts`, a partial of its own that refuses staging and
  production by id, and are services of their own, `Postgres-<name>` and
  `Redis-<name>`: **the `Postgres` and `Redis` of staging and production stay
  in the dashboard, no file declares them, and no other environment holds an
  instance of them**.
- **A red release run leaves production on the previous version**, and Railway
  marks the deployment `SKIPPED`. Re-running the workflow does not restart the
  deploy; press **Redeploy** in Railway (#215).
- **A replaced deployment goes from `SUCCESS` to `REMOVED`.** Its log ends
  `sending signal SIGTERM to container`, `Stopping Container`, with no
  `npm error`: Next closes the server and finishes pending requests. `CRASHED`
  on a deployment now means a crash (#525).

### Variables of the web service

By name; no value is in the repository. The lists are in `.railway/railway.ts`.

| Variable | Staging | Production | Note |
|---|---|---|---|
| `DATABASE_URL`, `REDIS_URL` | set | set | references to that environment's own Postgres and Redis. Staging's each end in a query string, see *Staging sleeps* |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | set | set | per environment |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | set | set | from that environment's Google project |
| `FOOTBALL_DATA_API_KEY`, `TASO_API_KEY` | set | set | **the same key in both** |
| `TASO_HASH_SALT` | set | set | signs each TASO request when set; absent sends them unsigned, which TASO refuses since 2026-10-15. Temporary, until official access (decisions/681) |
| `FOOTBALL_DATA_EARLIEST_SEASON`, `FOOTBALL_DATA_REFRESH_INTERVAL_SECONDS` | `2023`, `3600` | `2023`, `3600` | how far back history is stored, and how old stored matches may be before a refresh |
| `AXIOM_TOKEN`, `AXIOM_DATASET` | dataset `footy-trends` | dataset `footy-trends-prod` | a token per environment |
| `NEXT_PUBLIC_SENTRY_DSN` | set | set | per environment |
| `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` | set | set | read by the build, which uploads source maps to that environment's own Sentry project. The token is an organisation token, **its own in each**. Only Railway's builds hold one; CI's build uploads nothing (decisions/830) |
| `HEALTH_PROVIDERS_TOKEN` | set | set | **its own in each**; without it in a request's header, `?providers=1` makes no TASO call. Production's is also the Actions secret (decisions/814) |
| `LOG_LEVEL` | `info` | `info` | why `info` is safe: `docs/setup/021` |
| `AUTH_ALLOWED_EMAILS` | set | absent | unset means anyone may sign in |
| `AUTH_CLIENT_IP_HEADERS`, `AUTH_TRUSTED_PROXIES` | present, **empty on purpose** | absent | the default, `x-real-ip`, is right behind Railway's edge (decisions/309) |
| `SENTRY_TRACES_SAMPLE_RATE`, `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` | absent | set | production: 0.1. Absent means the in-code default, also 0.1 (decisions/656). What an event carries is not a variable: `DATA_COLLECTION` in `src/lib/platform/sentry-config.ts`, every environment (decisions/565) |

The `predictions` service holds its own: `DATABASE_URL`, `REDIS_URL`, the two
provider keys, `TASO_HASH_SALT` when the web service has it, `FOOTBALL_DATA_EARLIEST_SEASON`, `AXIOM_TOKEN`, `AXIOM_DATASET`
and `NODE_ENV`.

### Staging sleeps

Staging's web service is asleep unless someone is using it, which stops it
being charged for memory it holds idle (#551). Railway puts a service to sleep
5 to 10 minutes after its **last outbound packet**, and wakes it on the next
request. Production never sleeps: `.railway/railway.ts` leaves the switch out
there, and an apply unsets what the file leaves out. Measured on 2026-10-05:
planned against a service that has it on, the file without it shows
`deploy.sleepApplication (true → null)`. Declaring `false` instead plans as a
change on every run, because Railway stores off as unset.

**Four settings, all on staging, and it stays awake if any one is missing.**
Each was found by reading the service's network flow log
(`railway logs -s footy-trends -e staging --network`):

| Setting | Where | What it silences |
|---|---|---|
| `sleepApplication: true` | `.railway/railway.ts`, staging's entry (`sleepsWhenIdle`) | nothing: it is the switch |
| `DATABASE_URL` is `${{Postgres.DATABASE_URL}}?idle_timeout=20` | the web service's variable, dashboard | `postgres` 3.4.9 keeps idle connections open and sends a TCP keepalive on each every 60 s (its defaults: `idle_timeout` none, `keep_alive` 60); with this it closes them after 20 idle seconds. `idle_timeout` is a documented option, and the library reads options from the address |
| `REDIS_URL` is `${{Redis.REDIS_URL}}?keepAlive=off` | the web service's variable, dashboard | ioredis sends a keepalive every 30 s. It turns them on only when the option is a number, and a value from the address arrives as text. Read in the source of the pinned `ioredis` 6.0.0 (`built/Redis.js`, `typeof options.keepAlive === "number"`) and seen in the flow log, where the 30 s packets stopped; it is that version's behaviour, not a documented switch, and the option has no documented "off" |
| `--tcp-keepalive 0` at the end of the start command | the `Redis` service, dashboard | the Redis server probes each client every 300 s, and the app's reply is an outbound packet |

Measured on 2026-10-05: asleep 10.5 minutes after the last packet; the first
request after that answered 200 in 1.7 s, with no 502, and `/api/health` then
reported the database and Redis reachable.

A merge to `main` deploys to a sleeping staging as it does to a waking one.
Seen the same day: the service was `SLEEPING` when #548 merged, and the
deployment built, ran the migrations and passed the health check in 2 min 16 s,
with nothing done in Railway.

- **The two variables are values, and the file keeps them.** `.railway/railway.ts`
  declares both with `preserve()`, so an apply leaves the query strings alone. A
  staging rebuilt from zero needs them set again by hand.
- **An upgrade of `ioredis` or `postgres` can undo it** (6.0.0 and 3.4.9 when
  this was measured). Two tests pin what the query strings rely on, so a
  Renovate bump that changes it fails: `tests/unit/lib/platform/staging-sleep-settings.test.ts`
  connects ioredis to a local listener and checks which keepalive it puts on
  the socket, and `tests/integration/staging-sleep-settings.test.ts` checks
  against the test database that postgres.js closes a connection idle past
  its timeout and holds any other open with a 60 s keepalive. If staging stops
  sleeping anyway, the flow log shows which connection is talking.
- **A request wakes it**, from the internet or from another service in the
  project. Nothing scheduled runs on staging.

### The predictions cron

`npm run predictions -- log`, hourly on the hour (UTC), production only
(specs/052). It skips `next build`. It writes `live` rows to `predictions`,
and then the `backtest` rows of finished matches that have none, of every
model (specs/057); a row that exists is left as it is. Straight after its
refresh, before any of that, it settles every open Arvauspeli guess whose match
has finished, been abandoned or awarded, or moved earlier than the guess
(specs/072, specs/076), and pays a played match's rarity bonuses (specs/073)
and the rewards for beating the prediction models (specs/074);
a match that fails to settle is named in the run's
failures. A match whose guesses still wait for a reason worth a look (gone
from the store, a status not seen before, no result 48 hours after kickoff)
gets a `warn`, `Arvauspeli guesses still waiting`, once per run.
Then it settles the season guesses whose season has answered them (specs/075):
the six once the regular season is played, the rest once both groups are,
judged by the standings page's own tables, and voids and refunds one still
open once the next season's first fixture is stored. It logs
`Arvauspeli season guesses settled` every run, and names a season guess that
fails to settle in the run's failures.

The run that starts at 03:00 UTC first refreshes every competition's current
season (specs/080): the 14 domestic competitions' matches and group tables
(and, while TASO's newest season has no matches, the season their pages show),
and the 10 foreign ones' matches, the upcoming season too once football-data
lists it. Not the national-team pages' competitions, and never a past season.
It shares the run's pacers, so it adds no rate of its own, and logs `Daily
refresh finished`; a competition that fails is named in the run's failures. The
same step alone is `DATABASE_URL=<that environment> npm run predictions --
refresh`: on staging, which has no cron, and after a 03:00 run that failed. Run
by hand, it is a second process on the football-data key production's cron and
pages use, so run it away from the top of the hour: on 2026-11-23 a run at
:02 got 429s for two competitions.

The whole backtest is still run by hand, per environment:
`DATABASE_URL=<that environment> npm run predictions -- backtest`, from a
checkout of the commit that environment runs. It rewrites every row.

- **After a release that adds a model or a predicted competition**, so the
  hour's run does not compute their whole history: it would, in about 30 s.
- **On staging, whenever its backtest rows should be current**: nothing
  scheduled runs there.

Settling alone is `DATABASE_URL=<that environment> npm run predictions --
settle`: on staging, which has no cron, whenever its guesses should be settled.

## Databases

| | Staging | Production | Local | Tests |
|---|---|---|---|---|
| Postgres | Railway, v18 | Railway, v18 | `docker-compose.yml`, `postgres:18-alpine` | the local server: e2e `<name>_test` (decisions/304), integration `<name>_integration_test` (decisions/674); `<name>_stand_in_<port>_test` for e2e with `E2E_TASO_STUB=1`, its TASO rows and TASO predictions cleared each run (decisions/674) |
| Redis | Railway, 8.2 | Railway, 8.2 | `docker-compose.yml`, `redis:8-alpine` | the local one; integration tests mock the cache; e2e uses its database 1 (decisions/615), or with `E2E_TASO_STUB=1` starts its own `redis:8-alpine` container, `footy-trends-e2e-stand-in-<E2E_PORT>`, on `127.0.0.1:6380`, data kept in the volume `footy-trends-e2e-redis-<port>`, every key but football-data's answers cleared each run (decisions/674) |

- **Schema:** `src/db/schema.ts`; migrations in `drizzle/`, named
  `<verb>_<what>`, never edited once applied anywhere (CLAUDE.md).
- **One trigger,** `game_group_member_last_out` (`0029_create_game_group`):
  it deletes an Arvauspeli group once its last membership is gone, whether by
  leaving or by an account's deletion. `drizzle-kit` does not track triggers,
  so a change to it is a migration written by hand (decisions/078).
- **`DATABASE_URL` is required, and nothing stands in for it.** Unset or
  empty, the first query and `npm run db:migrate` fail with a line naming the
  variable; neither falls back to `localhost` or the `PG*` variables, which is
  what postgres.js does when handed nothing. The client is made on first use,
  so `next build` needs no database (#536).
- **Every statement on the app's client is cancelled after 10 s**
  (`STATEMENT_TIMEOUT_MS`, `src/db/index.ts`), a lock wait included, in every
  environment and in the scripts that share the client (`predictions`,
  `backfill`). The migrator and `npm run admin:role` open their own clients and
  set none in code. A `?statement_timeout=` on `DATABASE_URL` would override it,
  and would reach the migrator too, which reads the same URL; no environment sets
  one (decisions/665).
- **Redis holds two things:** the cache (`getCached`, JSON, TTL per key) and
  better-auth's rate-limit counters (decisions/318). A Redis outage must not
  take sign-in down; that record says how it does not.
- **History is filled by a backfill, not by traffic** (`docs/setup/022`). A new
  column on stored matches needs `npm run backfill -- --refetch` in each
  environment after its migration has deployed.
- **Zone levels of finished seasons are filled by `npm run backfill -- --zones`**
  (`docs/setup/022`, step 3c), once in each environment after the migration
  `create_taso_group_zones` has deployed. The season being played fills itself
  on its next sync; a finished season is never refetched, so without the run
  its tables show no zones (decisions/063).
- **The suites never touch the development database.** `npm run
  test:integration` creates and migrates `<name>_integration_test`, and `npm
  run test:e2e` `<name>_test`; e2e builds the application and serves that
  production build on port 3001.
  With `E2E_TASO_STUB=1`, a temporary override while TASO refuses our requests,
  e2e answers TASO from recorded fixtures on port 3002 and uses its own database
  and Redis container, so it reaches neither TASO nor development's Redis (decisions/672,
  decisions/674).

### Backups

Production's database only: staging's data can be made again, and Redis holds
nothing that cannot be rebuilt (decisions/807).

| | |
|---|---|
| What | `pg_dump --format=custom` of production, and every table's row count from the same snapshot (`npm run backup`) |
| When | daily 02:17 UTC, `database-backup.yml` |
| Where | Backblaze B2, account `Koodauspaja`, private bucket `footy-trends-db-backups`, region `eu-central-003` (Amsterdam) |
| Encrypted | with `age` on the runner, to the public keys in `scripts/backup/recipients.txt`. Each private key alone decrypts, and is held by its person, nowhere else: Miikka and Kalle |
| Kept | 30 days. Object Lock, governance mode, locks each file for 30 days; a lifecycle rule hides it 30 days after upload and deletes it a day later |
| Read by production as | `backup_reader`, a member of `pg_read_all_data`: reads every table, writes nothing. Created by hand (`docs/setup/027`) |
| Restore | `npm run backup:restore -- --b2-key=<file> --identity=<file>`: the newest backup into `footy-trends_restore_check` on the local Docker Postgres, then every table's count compared with the backup's |
| Last restored | 2026-11-21, from `20261121T142846Z`: 23 tables, 195 204 rows, every count equal |

- **Three B2 keys.** The workflow's, `footy-trends-db-backup-upload`, can only
  upload (`writeFiles`), to that bucket only: it cannot list, read or delete.
  The console's "Write Only" choice is not that: it includes `deleteFiles` and
  `bypassGovernance`, so such keys are made through the API. The restore's,
  `footy-trends-db-backup-read`, lists and reads, and stays with the people who
  restore. An account-wide key exists only while the bucket is being set up.
- **Railway's own volume backups: none,** in staging or production, and this
  plan cannot make them: new backups, schedules and point-in-time recovery are
  Railway Pro's. Read in the dashboard (`Postgres` → **Backups**, the only
  place they show) on 2026-11-21.
- **A failed run is a red run.** GitHub emails it only to whoever last changed
  the workflow's `cron` line. A run that never starts goes unnoticed: GitHub
  turns off a scheduled workflow after 60 days without repository activity.
- **Production's Postgres has a public address,** Railway's TCP proxy
  (`*.proxy.rlwy.net`). The backup connects through it and verifies the server
  against production's own root certificate, pinned in
  `scripts/backup/railway-postgres-ca.pem`, `CN=root-ca`, valid until
  **2028-11-23**. A new root turns the backup red until that file is replaced.

## GitHub

Repository `koodauspaja/footy-trends`, **public**. Read with `gh api
repos/:owner/:repo/rulesets` and its neighbours.

### Rulesets

| | `main` | `release` |
|---|---|---|
| Pull request required | yes, 0 approvals | yes, **1 approval** |
| Merge methods | squash, merge or rebase; history must stay linear | **merge commit only**, so `release` keeps `main`'s SHAs |
| Up to date before merge | required | **not** required (#221) |
| Required checks | `Typecheck, lint and unit tests`, `Production build`, `Integration tests`, `Issue checkboxes`, `Commit messages`, `SonarCloud scan`, `Sourcery review` | `Release — typecheck, lint and unit tests`, `Release — integration tests`, `Release — end-to-end tests` |
| Force push, deletion | blocked | blocked |

- **A required check is satisfied by `skipped`.** Sourcery skips when its
  budget is out, and the CI jobs skip for any actor outside the allowlist. A
  green merge box proves neither review nor CI (`docs/setup/011`).
- **Renaming a CI job blocks every merge** until the ruleset names the new one.
- **GitHub closes an issue on any `Closes #N`** in a pull request body or a
  merged commit message, even in backticks or prose.

### Workflows

| File | Runs on | Jobs | Notes |
|---|---|---|---|
| `ci.yml` | push to `main`, pull requests to `main` | unit (typecheck, lint, unit, shuffled unit), production build (`next build` with placeholder variables, the Axiom ones included), integration (Postgres 18 and Redis 8 as services), issue checkboxes, commit messages (every subject the pull request adds, and its title, decisions/841) | only for `OWNER_USERNAME`, `COLLABORATOR_USERNAME` and `renovate[bot]` |
| `sonarcloud.yml` | the same | scan, with coverage; the job waits for the quality gate, then on a pull request `npm run check:sonar` fails on any issue, hotspot or duplicated line Sonar holds for it, waived in Sonar or not | the same allowlist, except that anyone else's run fails at its first step instead of being skipped, since a skipped required check passes (decisions/935) |
| `release.yml` | pull requests to `release`, push to `release`, by hand | unit, integration, **e2e against a production build**, then tag and publish on a push; on a pull request the unit job also runs `npm run check:sonar -- main`, which fails while `main` has any issue, hotspot or duplicated line in Sonar, or Sonar has not analysed the commit released | uses the two provider keys; e2e runs nowhere else in CI |
| `taso-key-check.yml` | daily 06:00 UTC, by hand | asks production's `/api/health?providers=1`, with the token, whether TASO still answers | #113, decisions/814 |
| `database-backup.yml` | daily 02:17 UTC, by hand | `npm run backup`: production's database, encrypted, to B2 (*Backups*) | runs in the GitHub Environment `backup`, which only `main` can use and which has no reviewers, so the schedule never waits (decisions/807) |
| `railway-environment.yml` | by hand, with a name and a branch | `npm run railway:environment`: a new Railway environment, from nothing to a site that answers `/api/health` | runs in the GitHub Environment `railway-provisioning`, so it waits for a required reviewer; one run at a time (decisions/522) |

- **Every workflow's token is `contents: read`**, and a job widens only what it
  needs: the issue-checkbox job reads issues and pull requests, the Sonar job
  reads pull requests, the release's tag job writes contents.
- **Every action is pinned to a full commit hash**, with its release in a
  trailing comment, and Renovate keeps the hashes current
  (`helpers:pinGitHubActionDigests`). A `uses:` on a tag fails
  `tests/unit/config/workflow-action-pins.test.ts` (decisions/813).
- **Every job has a timeout**, three to four times its longest recent run
  (measured 2026-10-05).
- **A pull request's newer run cancels its older one** in `ci.yml`,
  `sonarcloud.yml` and `release.yml`. A push to `main` or `release` has a
  concurrency group of its own per commit, so it is never cancelled or evicted
  (#537).

Actions variables: `OWNER_USERNAME`, `COLLABORATOR_USERNAME`,
`FIRST_RELEASE_VERSION`. Secrets: `SONAR_TOKEN`, `FOOTBALL_DATA_API_KEY`,
`TASO_API_KEY`, `TASO_HASH_SALT` once set, which the release workflow's e2e and PR environments read (decisions/681), `HEALTH_PROVIDERS_TOKEN`, production's value, which `taso-key-check.yml` sends (decisions/814), and `CI_POSTGRES_PASSWORD`, the password of the Postgres
container a workflow run creates (any random value; nothing outside a run uses it). `SONAR_ORGANIZATION` and `SONAR_PROJECT_KEY` also exist as
secrets and nothing reads them: the values are in `sonar-project.properties`.
Workflows from forks need approval for all outside contributors.

`database-backup.yml` reads `BACKUP_DATABASE_URL`, `backup_reader`'s address,
and `B2_KEY_ID` and `B2_APPLICATION_KEY`, the upload-only key, all secrets of
the GitHub Environment `backup`. A repository secret could be read by a workflow
on any branch; an Environment limited to `main` cannot.

`railway-environment.yml` reads more, all of it secrets of the GitHub
Environment `railway-provisioning`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
and `AUTH_ALLOWED_EMAILS`, copied from staging on 2026-10-09, and
`RAILWAY_PROJECT_ID` and `RAILWAY_API_TOKEN`, stored the same day. **A
workspace token cannot `railway link`**: that command asks who the token
belongs to and answers Unauthorized. The job names the project to the CLI in
`RAILWAY_PROJECT_ID` instead, which needs no link.
That environment requires a review by the owner or the collaborator and
deploys from `main` only. **`RAILWAY_API_TOKEN` is a workspace token: it can
change production.** It is the only credential in GitHub that can, which is
why it is behind required reviewers and not among the repository's secrets.

### Versions and releases

The version is an annotated tag, created by `release.yml` after a merge to
`release` is green; it is not in `package.json`. `skills/release.md` is the
procedure. `/api/health` reports the commit production runs; the tag on that
commit is the version.

### The board

Organization project `Footy Trends` (number 2), private. Status: `Backlog`,
`Ready`, `In Progress`, `In Review`, `Done`.

- **The names are read by code.** `scripts/release/release-pr-plan.ts` finds the status
  options by name; renaming a column breaks `npm run release:pr`.
- **Nothing adds an issue to the board.** Every new issue is added by hand and
  set to `Backlog`. Merging a pull request moves its card to `Done`.
- **Every issue has a kind label and the matching Issue Type** (`enhancement` →
  Feature, `chore` → Task, `bug` → Bug) and domain labels, which the release
  notes and the release pull request's labels are built from
  (`docs/setup/002`). A release with a `deps`-scoped commit also carries
  `dependencies`, read from the commit (decisions/927).
- **Only a human moves a card to `Ready`**, or tells the agent to (CLAUDE.md).

## Review and analysis

| Tool | Configured in | Constraints |
|---|---|---|
| Sourcery | rules in its dashboard, mirrored and explained in `REVIEW_RULES.md`; `.sourcery.yaml` only enables the defaults | Pro plan: 300 000 diff characters per pull request, 1 500 000 per seat per rolling 7 days. Out of budget it posts a notice and its check-run reads `skipped`, which a required check accepts. A later push gets the quick check, a review whose whole body is `### Sourcery assessment` and `**Approved.**`, which is not a full review; `npm run check:sourcery -- <PR>` says which the head has, and a bare `@sourcery-ai review` comment forces a full one (`docs/setup/004`, `skills/open-pr.md`) |
| SonarCloud | `sonar-project.properties`, `sonarcloud.yml` | indexes the whole repository, so a source file no test imports scores 0%; `npm run test:unit` fails on such a file first (CLAUDE.md). The gate judges new code only, and the built-in profile gains rules without notice, so open issues can appear on `main` with the gate green; `npm run check:sonar` holds both to zero instead, a pull request on its own findings and a release on all of `main`'s (`decisions/935-sonar-gate.md`). One rule, `await` in a loop, is ignored in six named files (`decisions/592-sonar-zero-open-issues-again.md`), and one security rule, SHA-1 (`S4790`), in `scripts/backup/b2.ts` alone, because B2's upload API takes a SHA-1 checksum (`decisions/935-sonar-gate.md`). A waiver clicked in Sonar's interface does not count |
| Secret scanning | repository settings, section **Secret Protection** (`gh api repos/:owner/:repo --jq .security_and_analysis`) | scanning and push protection on since 2026-11-20; a push carrying a recognised key is rejected with `GH013`, and the rejection links to a page where the pusher can still allow the key by giving a reason, so it stops a mistake, not a pusher who means it. Non-provider patterns and validity checks stay `disabled`: the organisation is on the Free plan, and the API accepts a request to enable them with a 200 and changes nothing. The first scan of the history found no alerts (`decisions/809-secret-scanning.md`) |
| Renovate | `renovate.json` | Mondays before 07:00 Helsinki, at most 10 open, no automerge. It keeps the actions' pinned hashes current and pins any action that arrives on a tag (decisions/813) |
| Local gate | `npm run verify`, the pre-commit hook (lint, typecheck), the commit-msg hook (a subject that names the review instead of the change is refused, decisions/841), the pre-push hook (a branch other than `main` or `release` up to date with `origin/main`, skipped when the fetch fails; then, on a branch's first push only, a fresh e2e run, against a production build, unless the push changes only `specs/`, `decisions/`, `docs/`, `skills/` or root `.md` files), and Claude Code's `PreToolUse` hook on Bash in `.claude/settings.json`, which refuses `git add -A`/`--all`/`.`, `gh pr create` on an unpushed head or closing an issue with a box neither ticked nor explained (decisions/806), and `gh pr create` or a `@sourcery-ai review` request that no fresh e2e run covers (decisions/837) | the stages are checked against the workflows by a unit test |

## Observability

| | Where | Constraints |
|---|---|---|
| Errors | Sentry: `sentry.server.config.ts`, `sentry.edge.config.ts`, `src/instrumentation-client.ts`, all reading `src/lib/platform/sentry-config.ts` | three files, and the browser needs a `NEXT_PUBLIC_` copy of the sample rate. A blank variable means unset, not zero. A failure a client component catches goes to Sentry, not Axiom, through `reportClientError`, tagged `where` (decisions/604) |
| Logs | Pino with the `@axiomhq/pino` transport (`src/lib/platform/logger.ts`), one dataset per environment | **Policy (2026-10-04): deploy-time failures show in Railway's log; everything the app does goes to Axiom.** With Axiom configured, the app's logger writes to Axiom only, so Railway's log holds the build, the migrations and Next's startup lines, and nothing from the running app. `info` logs once per outbound provider request and once per health check, so volume follows cache misses, not traffic (`docs/setup/021`). An admin's write (a role change, a deletion, a forced refresh) and each hourly predictions run are one `info` line each, with ids and never an address. A refused sign-in is a `warn` with no fields (decisions/603). Logging is a feature requirement: a spec says what the feature logs (`skills/write-spec.md`, item 8). |
| Health | `/api/health`; `?providers=1` also asks TASO, given the token | an uncached provider call, so it needs `HEALTH_PROVIDERS_TOKEN` in the `x-health-providers-token` header; without it the answer has no `checks.taso` (decisions/814) |
| CSP reports | the Sentry project of the build's `NEXT_PUBLIC_SENTRY_DSN`, as security events | sent only by builds with a DSN, so not by e2e or CI (decisions/656). The address is fixed at build time (decisions/808) |

## Response headers

Every route, from `src/lib/platform/security-headers.ts` through `headers()` in
`next.config.ts` (decisions/808). Railway's edge adds none of its own.

| Header | Value |
|---|---|
| `Strict-Transport-Security` | `max-age=63072000`, no `includeSubDomains` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | camera, microphone, geolocation, payment, USB and topics off |
| `Content-Security-Policy-Report-Only` | **report-only, not enforced.** Own origin only, but inline scripts and styles allowed and images from any HTTPS host; no framing, plugins or foreign form targets |
| `X-Powered-By` | not sent (`poweredByHeader: false`) |

## Sign-in

better-auth with Google, signed-in features gated by `canSeeAnalytics()`.

- **Two Google Cloud projects** (#264): `footy-trends` (Testing) for local and
  staging, `footy-trends-prod` (Published) for production. Publishing status
  belongs to a project, not a client.
- **Google's test-user list restricts nothing** for the three basic scopes this
  app requests. Staging's restriction is `AUTH_ALLOWED_EMAILS`, in the app
  (#314).
- **The first admin of an environment is granted by hand**, in the database
  (`docs/setup/023`); after that, admins manage roles at `/yllapito`.
- **Rate limiting needs the client's address**, read from `x-real-ip`, which
  Railway's edge overwrites (decisions/309).

## Data providers

| Provider | Key | Constraints |
|---|---|---|
| football-data.org | registered, free tier (`docs/setup/007`) | 10 requests a minute **per key**, and the key is shared by staging, production, local e2e runs and the backfill. Every response is cached (REVIEW_RULES.md) |
| TASO (Palloliitto) | **scraped from a browser session, not issued** (`docs/setup/020`) | it can stop working without notice, in both environments at once; `taso-key-check.yml` asks daily. Access on Palloliitto's own terms is #307 |

## What the scripts assume

A change to the thing on the left needs the script on the right checked.

| Thing | Script |
|---|---|
| The board's status names | `scripts/release/release-pr-plan.ts` |
| The local services in `docker-compose.yml` | `scripts/local/services-plan.ts`, `scripts/local/ensure-services.ts` |
| The test databases' names: `_test` for e2e, `_integration_test` for integration | `scripts/db/with-test-db.ts`, the integration suite's global setup |
| The checkbox and reason shape on issues | `scripts/checks/issue-boxes-plan.ts` |
| Conventional commit subjects | `scripts/release/next-version.ts`, the release notes |
| CI's stages | `npm run verify`, compared with the workflows by a unit test |
