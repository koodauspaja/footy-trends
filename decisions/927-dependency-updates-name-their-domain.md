# 927 — Dependency updates name their domain: decisions

Chore #927. Adds to `decisions/780-release-domains-through-pull-requests.md` and `decisions/357-release-domains.md`. A release pull request is labelled with the domains of the issues its commits reference. Renovate's pull requests close no issue, so a release of dependency updates was labelled with nothing: v2.1.2, twelve Renovate updates and #744, resolved no domain, and `dependencies` was put on it by hand.

| Decision | Why |
|---|---|
| **A release with a commit scoped `deps` carries the `dependencies` domain** (`commitDomainsIn`) | Miikka: a release's dependency updates show as `dependencies`, the label Renovate already puts on its pull requests, not as `ci` |
| **The scope decides, not who opened the pull request** | Every Renovate commit carries the scope, `fix(deps):` or `chore(deps):`, and the notes already read it to file those commits as chores (`decisions/471-dependency-updates-are-chores.md`). It needs no GitHub lookup, so the domain holds even when no issue is referenced, and a dependency commit written by hand counts too. Asking GitHub who opened each pull request was the other option, and was not chosen |
| **A breaking dependency update counts too** | `feat(deps)!:` is still a dependency update. 471 sorts it under breaking changes, so `commitDomainsIn` reads every section, not only the chores |
| **`dependencies` leaves `KIND_LABELS`** | It had been there since #357 built the feature, with no reason recorded, so no route could make it a domain: an issue labelled `dependencies`, like #744, gave nothing. It names what a change touches, third-party packages, not what kind of work it is |
| **A pull request's own labels still count for nothing** | 357's and 780's reason stands. Renovate's `dependencies` label on its pull request is not what gives the domain: the commit's scope is |
| **`ci` no longer claims dependencies** | Its description read "Workflows, review gates, release tooling and dependencies". It and the `dependencies` label's new description match the table in `docs/setup/002-github-project-board.md` |

Checked on the branch, `GH_TOKEN=$(gh auth token) npx tsx scripts/release/release-version.ts <from> <to> --print=json`:

| Range | `main` | This branch | This branch without the commits' own domain |
|---|---|---|---|
| v2.1.1 → v2.1.2 | none | `dependencies` | not run |
| v2.1.0 → v2.1.1 | `testing` | `dependencies`, `testing` | `testing` |
