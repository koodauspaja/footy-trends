import { describe, expect, it } from "vitest";
import {
  analysedRevision,
  analysisPath,
  duplicatedLines,
  duplicationPath,
  HOTSPOT_STATUSES,
  hotspotFindings,
  hotspotsPath,
  issueFindings,
  issuesPath,
  type Report,
  type SonarScope,
  scopeFromArguments,
  scopeName,
  verdict,
} from "../../../../scripts/checks/sonar-gate-plan";

/**
 * What SonarCloud must hold for a pull request or for `main` to pass, which is
 * nothing, and how each answer of its API is read.
 *
 * decisions/935-sonar-gate.md
 */

const KEY = "koodauspaja_footy-trends";
const PULL: SonarScope = { pullRequest: 934 };
const MAIN: SonarScope = { branch: "main" };
const COMMIT = "20b7883c656ada6c59d290946f3bafd253cae885";
const OTHER = "0d29809afad731feec91606a5e9c56bf88d94c1c";

function query(path: string): Record<string, string> {
  return Object.fromEntries(new URL(path, "https://sonarcloud.io").searchParams);
}

const CLEAN: Report = {
  issues: { total: 0, lines: [] },
  hotspots: { total: 0, lines: [] },
  duplicated: 0,
};

describe("the paths asked", () => {
  it("asks for every issue of a pull request, waived ones included", () => {
    const path = issuesPath(KEY, PULL);

    expect(path.startsWith("/api/issues/search?")).toBe(true);
    expect(query(path)).toEqual({
      componentKeys: KEY,
      issueStatuses: "OPEN,CONFIRMED,ACCEPTED,FALSE_POSITIVE",
      ps: "500",
      pullRequest: "934",
    });
  });

  it("asks for main's issues by branch", () => {
    expect(query(issuesPath(KEY, MAIN))).toMatchObject({ branch: "main" });
    expect(query(issuesPath(KEY, MAIN))).not.toHaveProperty("pullRequest");
  });

  it("asks for hotspots by review status, naming each, never leaving it to the default", () => {
    expect(HOTSPOT_STATUSES).toEqual(["TO_REVIEW", "REVIEWED"]);
    const path = hotspotsPath(KEY, PULL, "REVIEWED");

    expect(path.startsWith("/api/hotspots/search?")).toBe(true);
    expect(query(path)).toEqual({
      projectKey: KEY,
      status: "REVIEWED",
      ps: "500",
      pullRequest: "934",
    });
  });

  it("asks for new duplicated lines on a pull request, and every one on main", () => {
    expect(query(duplicationPath(KEY, PULL))).toEqual({
      component: KEY,
      metricKeys: "new_duplicated_lines,new_lines,new_violations",
      pullRequest: "934",
    });
    expect(query(duplicationPath(KEY, MAIN))).toEqual({
      component: KEY,
      metricKeys: "duplicated_lines,new_lines,new_violations",
      branch: "main",
    });
  });

  it("asks for main's latest analysis alone", () => {
    const path = analysisPath(KEY);

    expect(path.startsWith("/api/project_analyses/search?")).toBe(true);
    expect(query(path)).toEqual({ project: KEY, branch: "main", ps: "1" });
  });
});

describe("scopeName", () => {
  it("names a pull request, main, and main at a commit", () => {
    expect(scopeName(PULL)).toBe("pull request #934");
    expect(scopeName(MAIN)).toBe("main");
    expect(scopeName({ branch: "main", revision: COMMIT })).toBe("main at 20b7883");
  });
});

describe("issueFindings", () => {
  it("lists each issue with its place, rule and message, and says which were waived", () => {
    const findings = issueFindings({
      total: 3,
      issues: [
        {
          component: `${KEY}:scripts/backup/b2.ts`,
          line: 108,
          rule: "typescript:S4790",
          message: "Weak hash.",
          issueStatus: "FALSE_POSITIVE",
        },
        {
          component: `${KEY}:src/db/migrate.ts`,
          line: 53,
          rule: "typescript:S7785",
          message: "Top-level await.",
          issueStatus: "ACCEPTED",
        },
        {
          component: `${KEY}:README.md`,
          rule: "md:S1",
          message: "File-wide.",
          issueStatus: "OPEN",
        },
      ],
    });

    expect(findings).toEqual({
      total: 3,
      lines: [
        "  scripts/backup/b2.ts:108 typescript:S4790 (marked false positive in SonarCloud): Weak hash.",
        "  src/db/migrate.ts:53 typescript:S7785 (accepted in SonarCloud): Top-level await.",
        "  README.md md:S1: File-wide.",
      ],
    });
  });

  it("still lists an issue SonarCloud gave no component", () => {
    expect(
      issueFindings({ total: 1, issues: [{ rule: "r", message: "m", issueStatus: "OPEN" }] }).lines
    ).toEqual(["  ? r: m"]);
  });

  it("refuses an answer with no list or no total, so nothing unread passes", () => {
    expect(() => issueFindings({ total: 0 })).toThrow(TypeError);
    expect(() => issueFindings({ total: 0 })).toThrow("no issues list and total");
    expect(() => issueFindings({ issues: [] })).toThrow("no issues list and total");
    expect(() => issueFindings(null)).toThrow("no issues list and total");
  });
});

describe("hotspotFindings", () => {
  it("lists each hotspot with its rule, category and status, and how a review in SonarCloud resolved it", () => {
    expect(
      hotspotFindings({
        paging: { total: 2 },
        hotspots: [
          {
            component: `${KEY}:scripts/backup/b2.ts`,
            line: 108,
            ruleKey: "typescript:S4790",
            securityCategory: "weak-cryptography",
            status: "REVIEWED",
            resolution: "SAFE",
            message: "Weak hash.",
          },
          {
            component: `${KEY}:src/db/index.ts`,
            line: 9,
            ruleKey: "typescript:S5332",
            securityCategory: "others",
            status: "TO_REVIEW",
            message: "Check this.",
          },
        ],
      })
    ).toEqual({
      total: 2,
      lines: [
        "  scripts/backup/b2.ts:108 typescript:S4790 (weak-cryptography, REVIEWED as SAFE in SonarCloud): Weak hash.",
        "  src/db/index.ts:9 typescript:S5332 (others, TO_REVIEW): Check this.",
      ],
    });
  });

  it("refuses an answer with no list", () => {
    expect(() => hotspotFindings({ paging: { total: 0 } })).toThrow("no hotspots list and total");
  });
});

describe("duplicatedLines", () => {
  const answer = (...measures: unknown[]) => ({ component: { measures } });

  it("reads main's count from its value and a pull request's from its period", () => {
    expect(duplicatedLines(answer({ metric: "duplicated_lines", value: "12" }), MAIN)).toBe(12);
    expect(
      duplicatedLines(
        answer({ metric: "new_duplicated_lines", periods: [{ index: 1, value: "3" }] }),
        PULL
      )
    ).toBe(3);
  });

  it("is 0 for a pull request that changed no line Sonar analyses, shown by its issue count", () => {
    const issues = { metric: "new_violations", periods: [{ value: "0" }] };

    expect(duplicatedLines(answer(issues), PULL)).toBe(0);
    expect(
      duplicatedLines(answer(issues, { metric: "new_lines", periods: [{ value: "0" }] }), PULL)
    ).toBe(0);
  });

  it("refuses an answer with no measures at all, which only looks like nothing new", () => {
    expect(() => duplicatedLines(answer(), PULL)).toThrow("no readable new_duplicated_lines");
    expect(() =>
      duplicatedLines(answer({ metric: "new_violations", periods: [{}] }), PULL)
    ).toThrow("no readable new_duplicated_lines");
  });

  it("refuses a pull request's count missing beside new lines", () => {
    expect(() =>
      duplicatedLines(answer({ metric: "new_lines", periods: [{ value: "47" }] }), PULL)
    ).toThrow("no readable new_duplicated_lines");
  });

  it("refuses main's count missing, or any count unreadable", () => {
    expect(() => duplicatedLines(answer(), MAIN)).toThrow(TypeError);
    expect(() => duplicatedLines(answer(), MAIN)).toThrow("no readable duplicated_lines");
    expect(() => duplicatedLines(answer({ metric: "duplicated_lines", value: "" }), MAIN)).toThrow(
      "no readable duplicated_lines"
    );
    expect(() => duplicatedLines(answer({ metric: "duplicated_lines" }), MAIN)).toThrow(
      "no readable duplicated_lines"
    );
    expect(() =>
      duplicatedLines(answer({ metric: "new_duplicated_lines", periods: [{}] }), PULL)
    ).toThrow("no readable new_duplicated_lines");
    expect(() => duplicatedLines({ component: {} }, MAIN)).toThrow("no readable duplicated_lines");
  });
});

describe("analysedRevision", () => {
  it("reads the commit of the latest analysis", () => {
    expect(analysedRevision({ analyses: [{ revision: COMMIT }] })).toBe(COMMIT);
  });

  it("refuses an answer that names no commit", () => {
    expect(() => analysedRevision({ analyses: [] })).toThrow(TypeError);
    expect(() => analysedRevision({ analyses: [] })).toThrow("names no analysed commit");
    expect(() => analysedRevision({ analyses: [{}] })).toThrow("names no analysed commit");
    expect(() => analysedRevision(null)).toThrow("names no analysed commit");
  });
});

describe("verdict", () => {
  it("passes nothing at all, and says what it read", () => {
    expect(verdict(PULL, CLEAN)).toEqual({
      passed: true,
      lines: [
        "SonarCloud, pull request #934:",
        "Issues: 0",
        "Security hotspots: 0",
        "Duplicated lines: 0",
      ],
    });
  });

  it("fails on one issue, listing it", () => {
    const result = verdict(MAIN, { ...CLEAN, issues: { total: 1, lines: ["  a.ts:1 r: m"] } });

    expect(result.passed).toBe(false);
    expect(result.lines).toContain("  a.ts:1 r: m");
  });

  it("fails on one hotspot", () => {
    expect(verdict(PULL, { ...CLEAN, hotspots: { total: 1, lines: ["  h"] } }).passed).toBe(false);
  });

  it("fails on one duplicated line", () => {
    const result = verdict(PULL, { ...CLEAN, duplicated: 1 });

    expect(result.passed).toBe(false);
    expect(result.lines).toContain("Duplicated lines: 1");
  });

  it("says how many findings it could not list", () => {
    expect(verdict(MAIN, { ...CLEAN, issues: { total: 3, lines: ["  one"] } }).lines).toContain(
      "  …and 2 more"
    );
  });

  it("fails rows listed under a total of 0, counting the rows", () => {
    const result = verdict(PULL, { ...CLEAN, hotspots: { total: 0, lines: ["  h"] } });

    expect(result.passed).toBe(false);
    expect(result.lines).toContain("Security hotspots: 1");
  });

  it("fails main when the latest analysis is of another commit", () => {
    const result = verdict({ branch: "main", revision: COMMIT }, { ...CLEAN, analysed: OTHER });

    expect(result.passed).toBe(false);
    expect(result.lines[1]).toBe(
      "  The latest analysis is of 0d29809, not 20b7883. Rerun this job once SonarCloud has analysed it; if it already has, an older commit's analysis finished after it, so rerun SonarCloud's analysis of main for 20b7883 first."
    );
  });

  it("passes main analysed at the commit named", () => {
    expect(
      verdict({ branch: "main", revision: COMMIT }, { ...CLEAN, analysed: COMMIT }).passed
    ).toBe(true);
  });
});

describe("scopeFromArguments", () => {
  it("reads a pull request number", () => {
    expect(scopeFromArguments(["934"])).toEqual({ pullRequest: 934 });
  });

  it("reads main, with or without the commit it must have analysed", () => {
    expect(scopeFromArguments(["main"])).toEqual({ branch: "main" });
    expect(scopeFromArguments(["main", COMMIT])).toEqual({ branch: "main", revision: COMMIT });
  });

  it("refuses anything else", () => {
    for (const args of [
      [],
      ["0"],
      ["0x10"],
      ["1e2"],
      ["99999999999999999999"],
      ["934", COMMIT],
      ["main", "20b7883"],
      ["main", COMMIT, "extra"],
      ["release"],
    ]) {
      expect(scopeFromArguments(args)).toBeNull();
    }
  });
});
