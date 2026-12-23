# 933 — Script entry points use top-level await: decisions

Chore #933. SonarCloud's quality gate passed on `main` while `main` had 14 open issues, all `typescript:S7785` ("Prefer top-level await over using a promise chain"), one at the bottom of each of 14 command-line entry points. The gate judges new code only, a major code smell leaves the maintainability rating at A, and the pull-request analyses that added them, such as #833's, listed none. Nothing recorded them as accepted.

The third time `main` has gathered open issues behind a green gate, after `decisions/292-sonar-zero-open-issues.md` and `decisions/592-sonar-zero-open-issues-again.md`. 592 found the cause, rules Sonar adds that land on old lines, and proposed a check on `main`'s open count as a follow-up to agree; it was never built. A check that stops a merge while Sonar has an open issue is its own chore, not this one.

| Decision | Why |
|---|---|
| **An entry point awaits its `main` at the top level** | The package is ESM (`"type": "module"`, target ES2022), so every script can. `main().catch(…)`, `main().then(…, …)` and `void main()` were the only forms Sonar flagged; an entry point using `runWhenMain` is not flagged and is not changed |
| **What a script does on failure does not change** | A `catch` handler becomes the `catch` of a `try` around the `await`, word for word: the same message, `process.exitCode = 1`. `void main()` and `void runMigrations()` become a bare `await`, so a rejection still ends the process with a non-zero code and its stack, as the unhandled rejection did |
| **`release-version.ts --print=json` awaits its two lookups in one `try`** | Its `.then().then().catch()` chain becomes one `try`: any failure still sets exit code 1 and prints nothing to stdout, which is what `release-pr.ts` reads |
| **No test change** | No test or module imports any of the 14 files: each is behind a coverage exclusion because importing it would run it. That stays true; with top-level `await` an import would also wait for the script to finish |

Checked on the branch with `DATABASE_URL` pointing at a closed port, so no database is reached (a variable already set wins over `.env`):

| Command | Result |
|---|---|
| `tsx src/db/migrate.ts` | exit 1, with the connection error |
| `tsx scripts/db/grant-admin.ts --email=someone@example.com` | exit 1, `connect ECONNREFUSED` |
| `tsx scripts/backfill/backfill.ts` | exit 1, `Cannot reach the database` |
| `tsx scripts/predictions/predictions.ts settle` | exit 1, `Failed settle` |
| `release-version.ts v2.1.1 v2.1.2 --print=json` | `v2.1.3`, `["dependencies"]`, exit 0, as on `main` |
| The same with a bad GitHub token | exit 1 and nothing on stdout, as on `main` |

The backup, restore, Railway, Sentry, TASO-recording and review-count scripts were not run: each reaches production storage or an outside service. Typecheck covers their change, which is the same shape as the ones above.
