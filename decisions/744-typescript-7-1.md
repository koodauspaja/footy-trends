# 744 — TypeScript 7.1: decisions

Chore #744, the follow-up `decisions/650-typescript-7.md` set: TypeScript moves from 6.0.3 to 7.1.2, `latest` on npm since 2026-12-17. The four consumers 650 named, and the test that imports one of their types, move to 7.1's API: `typescript/sync`, a synchronous client of a `tsc` child process, for parsing and transpiling, and `typescript/ast` for the predicates, enums and types. Nothing keeps 6.x.

## Measured, 2026-12-18

| What | Result |
|---|---|
| `tsc --noEmit`, three runs, the first cold | 6.0.3: 20.0 s, 4.5 s, 2.8 s. 7.1.2 on the ported tree: 1.5 s, 0.70 s, 0.73 s |
| `next build` (Next 16.5.1) | Passes on 7.1.2, its TypeScript step in 1.4 s, with no warning |
| The comment checker's collection, 6.0.3 against 7.1.2, over all 806 tracked `.ts`/`.tsx` files | Identical on all 806: 10 235 comments |
| `transpileModule` with `removeComments`, as `backfill-run.test.ts` uses it | Byte-identical to 6.0.3 for `scripts/backfill/backfill-run.ts` and `scripts/backfill/backfill.ts` |
| A tree read after its lease is disposed | The same statements, positions, text and walk as before the dispose: the tree is decoded in this process |
| A process that never closes its client | Exits, and leaves no `tsc` behind: the library kills its children on exit |
| A string compiler option, `target: "esnext"` | The compiler process panics (`interface {} is string, not float64`) instead of returning an error. `ScriptTarget.ESNext` works |
| CI's Typecheck step | 3 s on this pull request's first run, against 10–16 s on 6.0.3's last six green runs |
| SonarCloud | Analysed this pull request with no issue and no hotspot. Its log reads `Creating TypeScript(6.0.3) program` while the lockfile has 7.1.2, so it uses a TypeScript of its own, not ours |
| A Railway environment from this branch (`ts71`, by `railway-environment.yml`) | Built, and `/api/health` reported the database and Redis ok at this branch's commit |

| Decision | Why |
|---|---|
| **A full upgrade to 7.1.2, pinned exactly like 6.0.3 was** | 650's decision, now that 7.1 is stable. The trials of `7.1.1-rc` and 7.1.2 failed on the same five files and nothing else |
| **`parse` disposes each lease as soon as it has the tree** | The tree is read in this process, so the compiler process's copy serves nothing. A run over the repository would otherwise hold all 806 trees there until exit |
| **The comment checker's client is never closed** | Its only caller is the unit test, and the library kills its children on process exit. A close function would be an export for nobody |
| **Each ported test file opens one client and closes it in `afterAll`** | One process per file, not one per parse. The file owns it, so the file ends it |
| **Compiler options are passed as the enum's number** | A string crashes the compiler process instead of failing. The comment in `backfill-run.test.ts` says so, because nothing else would |
| **`ImportClause.isTypeOnly` is read as `phaseModifier === SyntaxKind.TypeKeyword`** | 7.1 has no `isTypeOnly` on the clause. 6.x's getter returned the same comparison, and a probe gave the same answer for `import type`, `import type {}`, `import { type }`, a bare import and `import defer` |
| **`rendering-mode.test.ts` gains a test for the imports `moduleSpecifiers` skips** | That changed line had no test: replacing it with `false` passed. Each of its conditions now fails the new test when replaced |
| **`moduleSpecifiers` follows an import with a default binding beside type-only names, and an empty `{}` list** | Sourcery found both read as type-only, so a page reaching request state through either would have passed as static. A default binding is a value, and an empty list names nothing to erase. The one such import in `src/`, `pino` in `src/lib/platform/logger.ts`, names a package, which the walk does not follow, so no page's result changes |
| **`ScriptTarget.Latest` is dropped from `createSourceFile`** | 7.1 takes only a script kind and always parses the newest syntax. The comment checker still passes its kind, so a `.mjs` file is read as TypeScript as before |
| **Next's tsconfig `plugins` entry stays** | 7.1 has no `tsserver`, so the plugin does not load, which 650 accepted. But `next build` writes the entry back whenever it is missing and reformats the whole file, so removing it would leave the checkout changed after every build |
| **`scripts/environments/railway-environment.ts` is unchanged** | 7.1.2 accepts the destructuring the beta flagged (TS7031) |
| **Renovate's `<7` hold is removed, and `docs/infrastructure.md` and `docs/setup/010-renovate-setup.md` no longer mention it** | The hold existed for the missing parser, which 7.1 has |
