import { describe, expect, it } from "vitest";
import {
  commitDomainsIn,
  decideVersion,
  describeCommit,
  domainsFrom,
  formatReleaseNotes,
  InvalidFirstReleaseVersion,
  isMergeSubject,
  isStableVersionTag,
  issueRefsIn,
  labelsOfReferenceResponse,
  parseVersion,
  selectPreviousTag,
} from "../../../../scripts/release/next-version";

/**
 * How a release's version and notes are decided from the commits since the last
 * one.
 *
 * decisions/085-release-workflow.md
 * decisions/217-release-notes-format.md
 * decisions/357-release-domains.md
 * decisions/471-dependency-updates-are-chores.md
 * decisions/780-release-domains-through-pull-requests.md
 */

const c = (subject: string, body?: string) =>
  body === undefined ? { subject } : { subject, body };

describe("parseVersion", () => {
  it("accepts a tag with or without the v prefix", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
  });

  it("rejects anything that is not a three-part version", () => {
    expect(() => parseVersion("v1.2")).toThrow(/Not a version tag/);
    expect(() => parseVersion("release-2")).toThrow(/Not a version tag/);
  });
});

describe("isStableVersionTag", () => {
  it("accepts a plain three-part version, with or without the v", () => {
    expect(isStableVersionTag("v1.2.3")).toBe(true);
    expect(isStableVersionTag("1.2.3")).toBe(true);
  });

  it("rejects the tags that would otherwise crash the release workflow", () => {
    // `git tag --list v*` matches all of these, and parseVersion throws on
    // them — one hand-made tag would take the whole release down.
    expect(isStableVersionTag("v1.0.0-rc.1")).toBe(false);
    expect(isStableVersionTag("v2-old")).toBe(false);
    expect(isStableVersionTag("v1.0")).toBe(false);
    expect(isStableVersionTag("version-one")).toBe(false);
  });
});

describe("selectPreviousTag", () => {
  it("takes the newest tag when nothing is on HEAD", () => {
    expect(selectPreviousTag(["v1.2.0", "v1.1.0"], [])).toBe("v1.2.0");
  });

  it("skips a tag already on HEAD, so a rerun reproduces the same range", () => {
    // The tag was pushed but publishing the notes failed. Treating it as the
    // previous tag would compute an empty range and strand the release with no
    // notes and no way to recover by rerunning.
    expect(selectPreviousTag(["v1.2.0", "v1.1.0"], ["v1.2.0"])).toBe("v1.1.0");
  });

  it("ignores non-stable tags on the way", () => {
    expect(selectPreviousTag(["v2.0.0-rc.1", "v1.1.0"], [])).toBe("v1.1.0");
  });

  it("returns null when nothing usable remains", () => {
    expect(selectPreviousTag(["v1.0.0"], ["v1.0.0"])).toBeNull();
    expect(selectPreviousTag([], [])).toBeNull();
  });
});

describe("isMergeSubject", () => {
  it("recognises the merge commits a release itself produces", () => {
    expect(isMergeSubject("Merge pull request #190 from koodauspaja/chore/85")).toBe(true);
    expect(isMergeSubject("Merge branch 'main' into release")).toBe(true);
  });

  it("does not mistake an ordinary commit for one", () => {
    expect(isMergeSubject("feat: merge the two standings tables")).toBe(false);
  });
});

describe("decideVersion", () => {
  it("bumps the minor for a feat", () => {
    const d = decideVersion([c("feat: add the Helmarit page"), c("chore: tidy")], "v1.4.2");
    expect(d.next).toBe("v1.5.0");
    expect(d.bump).toBe("minor");
  });

  it("bumps the patch when there is no feat", () => {
    const d = decideVersion([c("fix: stop the blank page"), c("docs: explain why")], "v1.4.2");
    expect(d.next).toBe("v1.4.3");
    expect(d.bump).toBe("patch");
  });

  it("bumps the major for a ! subject, once past 1.0", () => {
    const d = decideVersion([c("feat!: drop the old URLs")], "v1.4.2");
    expect(d.next).toBe("v2.0.0");
    expect(d.bump).toBe("major");
  });

  it("bumps the major for a BREAKING CHANGE footer, once past 1.0", () => {
    const d = decideVersion(
      [c("refactor: rework routing", "BREAKING CHANGE: /matches is gone")],
      "v1.4.2"
    );
    expect(d.next).toBe("v2.0.0");
  });

  it("keeps a breaking change on the minor while below 1.0", () => {
    const d = decideVersion([c("feat!: drop the old URLs")], "v0.3.1");
    expect(d.next).toBe("v0.4.0");
    expect(d.bump).toBe("minor");
    expect(d.reasons.join(" ")).toMatch(/pre-1\.0/);
  });

  it("names the first release v0.1.0 rather than deriving it", () => {
    // `release` already holds the whole history, so the promotion range
    // describes only what followed the branch point. Deriving from it would
    // let a single docs commit name the first production release v0.0.1.
    const d = decideVersion([c("docs: one thing")], null);
    expect(d.previous).toBe("v0.0.0");
    expect(d.next).toBe("v0.1.0");
    expect(d.isFirstRelease).toBe(true);
    expect(d.reasons.join(" ")).toMatch(/first release/);
  });

  it("lets FIRST_RELEASE_VERSION name the first release", () => {
    // Whether a first tag is 0.x or 1.0.0 is a statement about stability, not a
    // fact about the commits, so it is the one thing the tool cannot derive.
    const d = decideVersion([c("docs: one thing")], null, { firstReleaseVersion: "v1.0.0" });
    expect(d.next).toBe("v1.0.0");
    expect(d.reasons.join(" ")).toMatch(/named explicitly/);
  });

  it("accepts the override without a v prefix", () => {
    expect(decideVersion([c("docs: x")], null, { firstReleaseVersion: "1.0.0" }).next).toBe(
      "v1.0.0"
    );
  });

  it("ignores the override once anything is tagged, so it cannot leak", () => {
    // Self-limiting by design: a variable left set after the first release must
    // not turn v0.1.1 into v1.0.0 forever after.
    const d = decideVersion([c("fix: x")], "v0.1.0", { firstReleaseVersion: "v1.0.0" });
    expect(d.next).toBe("v0.1.1");
  });

  it("throws on a mistyped override rather than quietly using the default", () => {
    expect(() =>
      decideVersion([c("docs: x")], null, { firstReleaseVersion: "one-point-oh" })
    ).toThrow(InvalidFirstReleaseVersion);
  });

  it("treats a blank override as absent", () => {
    expect(decideVersion([c("docs: x")], null, { firstReleaseVersion: "   " }).next).toBe("v0.1.0");
  });

  it("still reports the first release as v0.1.0 when the range has features", () => {
    const d = decideVersion([c("feat: a"), c("feat: b")], null);
    expect(d.next).toBe("v0.1.0");
    expect(d.isFirstRelease).toBe(true);
  });

  it("marks later releases as derived, not first", () => {
    const d = decideVersion([c("fix: a")], "v0.1.0");
    expect(d.isFirstRelease).toBe(false);
    expect(d.next).toBe("v0.1.1");
  });

  it("ignores the merge commit a release produces", () => {
    const d = decideVersion(
      [c("Merge pull request #1 from koodauspaja/x"), c("fix: one thing")],
      "v1.0.0"
    );
    expect(d.next).toBe("v1.0.1");
    expect(d.other).toHaveLength(0);
    expect(d.fixes).toEqual(["fix: one thing"]);
  });

  it("counts an unparseable subject as a patch rather than dropping it", () => {
    const d = decideVersion([c("tidied some things up")], "v1.0.0");
    expect(d.next).toBe("v1.0.1");
    expect(d.other).toEqual(["tidied some things up"]);
  });

  it("sorts commits into the groups release notes need", () => {
    const d = decideVersion(
      [
        c("feat!: breaking thing"),
        c("feat: new thing"),
        c("fix: fixed thing"),
        c("chore: other thing"),
      ],
      "v1.0.0"
    );
    expect(d.breaking).toEqual(["feat!: breaking thing"]);
    expect(d.features).toEqual(["feat: new thing"]);
    expect(d.fixes).toEqual(["fix: fixed thing"]);
    expect(d.other).toEqual(["chore: other thing"]);
  });

  it("files a dependency update as a chore, whichever type Renovate gave it", () => {
    // Renovate writes `fix(deps):` when the upstream release called itself a fix, a
    // fact about someone else's library. Nothing here was broken, and a reader
    // looking under `Bugs` for what went wrong should not find library bumps.
    const d = decideVersion(
      [
        c("fix(deps): update dependency next to v16.3.6 (#455)"),
        c("chore(deps): update dependency jsdom to v30.1.1 (#452)"),
        c("fix: a real one of ours"),
      ],
      "v1.0.0"
    );

    expect(d.fixes).toEqual(["fix: a real one of ours"]);
    expect(d.other).toEqual([
      "fix(deps): update dependency next to v16.3.6 (#455)",
      "chore(deps): update dependency jsdom to v30.1.1 (#452)",
    ]);
  });

  it("does not let a dependency update reach the minor as a feature", () => {
    // The case worth naming, because a feature moves the minor: a library's own
    // release being a feature says nothing about whether this application
    // gained one.
    const d = decideVersion([c("feat(deps): update dependency next to v17")], "v1.8.0");

    expect(d.features).toEqual([]);
    expect(d.other).toEqual(["feat(deps): update dependency next to v17"]);
    expect(d.bump).toBe("patch");
    expect(d.next).toBe("v1.8.1");
  });

  it("still treats a breaking dependency upgrade as breaking", () => {
    // `!` is a deliberate statement by whoever wrote it, not a type copied
    // from an upstream changelog — and an upgrade that breaks us is what it
    // is for.
    const d = decideVersion([c("feat(deps)!: drop Node 22")], "v1.8.0");

    expect(d.breaking).toEqual(["feat(deps)!: drop Node 22"]);
    expect(d.bump).toBe("major");
  });

  it("still calls a scoped fix of ours a fix", () => {
    // Only `deps` moves. `fix(analytics):` is ours and stays a bug.
    const d = decideVersion([c("fix(analytics): the comparison row")], "v1.0.0");

    expect(d.fixes).toEqual(["fix(analytics): the comparison row"]);
    expect(d.other).toEqual([]);
  });

  it("leaves the version alone when it moves one, since both are a patch", () => {
    const d = decideVersion([c("fix(deps): update dependency next to v16.3.6")], "v1.8.0");

    expect(d.bump).toBe("patch");
    expect(d.next).toBe("v1.8.1");
  });

  it("takes the highest bump when several apply", () => {
    const d = decideVersion([c("fix: a"), c("feat: b"), c("feat!: c")], "v1.2.3");
    expect(d.bump).toBe("major");
    expect(d.next).toBe("v2.0.0");
  });
});

describe("domainsFrom", () => {
  it("drops the labels that say what kind of work it is", async () => {
    // `enhancement` and `chore` describe the issue, not the part of the app.
    expect(domainsFrom(["enhancement", "auth", "chore", "taso"])).toEqual(["auth", "taso"]);
  });

  it("keeps a label it has never seen, because the taxonomy will grow", async () => {
    // A denylist, not an allowlist: an allowlist would silently omit every
    // domain added after this was written, and the line would still render.
    expect(domainsFrom(["enhancement", "brand-new-domain"])).toEqual(["brand-new-domain"]);
  });

  it("deduplicates across issues and sorts, so the line is stable", async () => {
    // Two issues in one release commonly share a domain; naming it twice, or in
    // whichever order the API answered, makes a diffable line noisy.
    expect(domainsFrom(["taso", "auth", "taso", "analytics"])).toEqual([
      "analytics",
      "auth",
      "taso",
    ]);
  });

  it("answers nothing when every label is a kind", async () => {
    expect(domainsFrom(["enhancement", "bug"])).toEqual([]);
  });

  it("keeps dependencies, which names what a release touches", () => {
    expect(domainsFrom(["chore", "dependencies"])).toEqual(["dependencies"]);
  });

  it("answers nothing for no labels at all", async () => {
    expect(domainsFrom([])).toEqual([]);
  });
});

const labels = (...names: string[]) => ({
  totalCount: names.length,
  nodes: names.map((name) => ({ name })),
});
const answer = (issueOrPullRequest: unknown) => ({ data: { repository: { issueOrPullRequest } } });
const issue = (...names: string[]) => answer({ __typename: "Issue", labels: labels(...names) });
const pullRequest = (...closes: string[][]) =>
  answer({
    __typename: "PullRequest",
    closingIssuesReferences: {
      totalCount: closes.length,
      nodes: closes.map((names) => ({ labels: labels(...names) })),
    },
  });

describe("labelsOfReferenceResponse", () => {
  it("reads the label names off an issue", () => {
    expect(labelsOfReferenceResponse(issue("enhancement", "guessing-game"), 775)).toEqual([
      "enhancement",
      "guessing-game",
    ]);
  });

  it("reads a pull request's labels off the issues it closes", () => {
    expect(
      labelsOfReferenceResponse(pullRequest(["enhancement", "predictions"], ["guessing-game"]), 771)
    ).toEqual(["enhancement", "predictions", "guessing-game"]);
  });

  it("ignores the pull request's own labels", () => {
    const payload = answer({
      __typename: "PullRequest",
      labels: labels("auth"),
      closingIssuesReferences: { totalCount: 1, nodes: [{ labels: labels("taso") }] },
    });

    expect(labelsOfReferenceResponse(payload, 315)).toEqual(["taso"]);
  });

  it("answers nothing for a pull request that closes no issue", () => {
    expect(labelsOfReferenceResponse(pullRequest(), 779)).toEqual([]);
  });

  it("answers nothing for a number that is no issue or pull request", () => {
    const payload = {
      data: { repository: { issueOrPullRequest: null } },
      errors: [
        {
          type: "NOT_FOUND",
          path: ["repository", "issueOrPullRequest"],
          message: "Could not resolve to an issue or pull request",
        },
      ],
    };

    expect(labelsOfReferenceResponse(payload, 99999)).toEqual([]);
  });

  it.each([
    [
      "an error other than not found",
      {
        errors: [
          { type: "NOT_FOUND", path: ["repository", "issueOrPullRequest"] },
          { type: "RATE_LIMITED", message: "slow down" },
        ],
      },
      /could not answer for #10: .*slow down/,
    ],
    [
      "a repository that cannot be found",
      {
        data: { repository: null },
        errors: [{ type: "NOT_FOUND", path: ["repository"], message: "no such repository" }],
      },
      /could not answer for #10: no such repository/,
    ],
    [
      "a not found error without a path",
      { errors: [{ type: "NOT_FOUND", message: "somewhere" }] },
      /could not answer for #10: somewhere/,
    ],
    [
      "a label without a name",
      answer({ __typename: "Issue", labels: { totalCount: 2, nodes: [{ name: "auth" }, {}] } }),
      /labels of #10: a label without a name/,
    ],
    [
      "a label whose name is not a string",
      answer({ __typename: "Issue", labels: { totalCount: 1, nodes: [{ name: 7 }] } }),
      /labels of #10: a label without a name/,
    ],
    ["an answer naming nothing", answer(null), /names no issue or pull request/],
    ["no answer at all", null, /names no issue or pull request/],
    [
      "a pull request without its closing issues",
      answer({ __typename: "PullRequest" }),
      /issues #10 closes: no list/,
    ],
    [
      "more closing issues than were read",
      answer({
        __typename: "PullRequest",
        closingIssuesReferences: { totalCount: 2, nodes: [{ labels: labels("taso") }] },
      }),
      /issues #10 closes: 2 counted, 1 read/,
    ],
    [
      "more labels on a closing issue than were read",
      answer({
        __typename: "PullRequest",
        closingIssuesReferences: {
          totalCount: 1,
          nodes: [{ labels: { totalCount: 2, nodes: [] } }],
        },
      }),
      /labels of an issue #10 closes: 2 counted, 0 read/,
    ],
    [
      "more labels on an issue than were read",
      answer({ __typename: "Issue", labels: { totalCount: 101, nodes: [] } }),
      /labels of #10: 101 counted, 0 read/,
    ],
  ])("throws for %s", (_case, payload, message) => {
    // A release labelled from part of an answer would say less than it should
    // with nothing looking wrong.
    expect(() => labelsOfReferenceResponse(payload, 10)).toThrow(message);
  });

  it("counts an issue once when a commit names it and the pull request closing it", () => {
    const direct = labelsOfReferenceResponse(issue("chore", "guessing-game"), 765);
    const through = labelsOfReferenceResponse(pullRequest(["chore", "guessing-game"]), 773);

    expect(domainsFrom([...direct, ...through])).toEqual(["guessing-game"]);
  });
});

describe("commitDomainsIn", () => {
  it.each([
    ["a fix", "fix(deps): update dependency next to v16.5.1 (#909)"],
    ["a chore", "chore(deps): update dependency jsdom to v31.3.0 (#922)"],
    ["a breaking change", "feat(deps)!: update dependency postgres to v5 (#930)"],
  ])("names dependencies for %s with the deps scope", (_case, subject) => {
    const decision = decideVersion([c("feat: a thing (#10)"), c(subject)], "v1.0.0");

    expect(commitDomainsIn(decision)).toEqual(["dependencies"]);
  });

  it("names it once however many dependencies a release updates", () => {
    const decision = decideVersion(
      [c("fix(deps): update dependency a to v2 (#1)"), c("chore(deps): update dependency b (#2)")],
      "v1.0.0"
    );

    expect(commitDomainsIn(decision)).toEqual(["dependencies"]);
  });

  it("names nothing for a release with no deps scope, whatever its subjects say", () => {
    const decision = decideVersion(
      [c("chore: update the dependency notes (#3)"), c("fix(ui): a deps label (#4)")],
      "v1.0.0"
    );

    expect(commitDomainsIn(decision)).toEqual([]);
  });
});

describe("issueRefsIn", () => {
  it("finds the issue behind every commit, across all four sections", async () => {
    const decision = decideVersion(
      [c("feat: a thing (#10)"), c("fix: another (#20)"), c("chore: tidy (#30)")],
      "v1.0.0"
    );

    expect(issueRefsIn(decision).sort((a, b) => a - b)).toEqual([10, 20, 30]);
  });

  it("takes both refs when a squash carries the issue and the pull request", async () => {
    // An issue and then its pull request: this repository's usual shape.
    const decision = decideVersion([c("fix: a thing (#309) (#315)")], "v1.0.0");

    expect(issueRefsIn(decision).sort((a, b) => a - b)).toEqual([309, 315]);
  });

  it("names an issue once however many commits reference it", async () => {
    const decision = decideVersion(
      [c("fix: first half (#309)"), c("fix: second half (#309)")],
      "v1.0.0"
    );

    expect(issueRefsIn(decision)).toEqual([309]);
  });

  it.each([
    ["issue zero, which cannot exist", "fix: a thing (#0)"],
    ["a number too large to be an id", "fix: a thing (#99999999999999999999)"],
  ])("ignores %s rather than asking GitHub about it", async (_case, subject) => {
    // A reference that cannot be an issue is dropped here instead of costing a
    // request that can only answer not found.
    const decision = decideVersion([c(subject)], "v1.0.0");

    expect(issueRefsIn(decision)).toEqual([]);
  });

  it("answers nothing when no commit references an issue", async () => {
    const decision = decideVersion([c("chore: tidy")], "v1.0.0");

    expect(issueRefsIn(decision)).toEqual([]);
  });
});

describe("formatReleaseNotes", () => {
  it("groups the commits under the headings that decided the version", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("feat: a thing"), c("fix: another"), c("chore: tidy")], "v1.0.0")
    );
    expect(notes).toContain("# release: v1.1.0");
    expect(notes).toContain("Changes since v1.0.0 — 1 feature, 1 bug, 1 chore.");
    expect(notes).toContain("## Features\n\n| | |\n|---|---|\n|  | A thing |");
    // `fix:` is a bug and everything else is a chore: the headings name the
    // work, not the classification.
    expect(notes).toContain("## Bugs\n\n| | |\n|---|---|\n|  | Another |");
    expect(notes).toContain("## Chores\n\n| | |\n|---|---|\n|  | Tidy |");
  });

  it("escapes a vertical bar, which would otherwise split the row into extra columns", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("feat: accept a|b as a separator (#9) (#10)")], "v1.0.0")
    );
    expect(notes).toContain("| #9 | Accept a\\|b as a separator |");
  });

  it("renders each entry as an issue reference and a sentence", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("feat: settle Sentry's production configuration (#140) (#204)")], "v1.0.0")
    );
    expect(notes).toContain("| #140 | Settle Sentry's production configuration |");
    expect(notes).not.toContain("feat:");
    expect(notes).not.toContain("(#204)");
  });

  it("pluralises the counts, and names only the categories with anything in them", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("feat: a"), c("feat: b"), c("chore: c")], "v1.0.0")
    );
    expect(notes).toContain("— 2 features, 1 chore.");
    expect(notes).not.toContain("bug");
  });

  it("adds no counts to a release with nothing categorised", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("Merge pull request #1 from koodauspaja/x")], "v1.0.0")
    );
    expect(notes).toContain("Changes since v1.0.0.");
  });

  it("counts a breaking change in the preamble", () => {
    const notes = formatReleaseNotes(decideVersion([c("feat!: a")], "v1.0.0"));
    expect(notes).toContain("— 1 breaking change.");
  });

  it("pluralises breaking changes and bugs", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("feat!: a"), c("feat!: b"), c("fix: x"), c("fix: y")], "v1.0.0")
    );
    expect(notes).toContain("— 2 breaking changes, 2 bugs.");
  });

  it("omits headings that have nothing under them", () => {
    const notes = formatReleaseNotes(decideVersion([c("fix: only this")], "v1.0.0"));
    expect(notes).not.toContain("## Features");
    expect(notes).not.toContain("## Breaking changes");
  });

  it("does not present the promotion range as a first release's contents", () => {
    // `release` is branched from `main` and already carries everything before
    // the branch point, so the range is a tail and not a changelog: under a
    // bare "Features" heading it understates a first release.
    const notes = formatReleaseNotes(decideVersion([c("feat: a")], null));
    expect(notes).toContain("the whole application reaching production");
    expect(notes).toContain("**not** the contents of this release");
    expect(notes).toContain("## Features since the branch point");
    expect(notes).not.toContain("## Features\n");
  });

  it("keeps the plain headings for a later release, where the range is the contents", () => {
    const notes = formatReleaseNotes(decideVersion([c("feat: a")], "v1.0.0"));
    expect(notes).toContain("Changes since v1.0.0 — 1 feature.");
    expect(notes).toContain("## Features\n");
    expect(notes).not.toContain("since the branch point");
  });

  it("never publishes an empty body, which would read as a mistake", () => {
    const notes = formatReleaseNotes(
      decideVersion([c("Merge pull request #1 from koodauspaja/x")], "v1.0.0")
    );
    expect(notes).toContain("No categorised commits in this range.");
  });
});

describe("describeCommit", () => {
  it("takes the issue reference, not the pull request, when the subject has both", () => {
    // A squash merge appends its own (#N), so a subject that already named an
    // issue ends with two. The issue says why the work happened.
    expect(describeCommit("chore: repair the allowlist (#210) (#212)")).toEqual({
      ref: "#210",
      description: "Repair the allowlist",
    });
  });

  it("uses the only reference when a commit names no issue, as Renovate's do", () => {
    expect(describeCommit("chore(deps): update dependency x to v2 (#145)")).toEqual({
      ref: "#145",
      description: "Update dependency x to v2",
    });
  });

  it("returns no reference when the subject carries none", () => {
    expect(describeCommit("feat: a thing")).toEqual({ ref: null, description: "A thing" });
  });

  it("keeps a subject that does not parse as a conventional commit", () => {
    expect(describeCommit("tidied things up")).toEqual({
      ref: null,
      description: "Tidied things up",
    });
  });

  it("strips the scope along with the type", () => {
    expect(describeCommit("fix(deps): bump the thing")).toEqual({
      ref: null,
      description: "Bump the thing",
    });
  });

  it("leaves an already-capitalised description alone", () => {
    expect(describeCommit("feat: TASO groups are synced").description).toBe(
      "TASO groups are synced"
    );
  });

  it("survives an empty summary without throwing", () => {
    expect(describeCommit("feat: (#12)")).toEqual({ ref: "#12", description: "" });
  });
});
