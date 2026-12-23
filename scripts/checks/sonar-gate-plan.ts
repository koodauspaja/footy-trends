/**
 * What SonarCloud must report, nothing at all, for a pull request to `main` or
 * for `main` before a release, and the findings to name when it reports more.
 * Pure: the reading is in `sonar-gate-steps.ts`.
 *
 * decisions/935-sonar-gate.md
 */
import type { Verdict } from "../shared/github-read";

export type SonarScope = { pullRequest: number } | { branch: "main"; revision?: string };

/**
 * Every issue SonarCloud still holds, including those marked accepted or false
 * positive in its interface: a waiver belongs in `sonar-project.properties`.
 *
 * decisions/935-sonar-gate.md
 */
export const ISSUE_STATUSES = "OPEN,CONFIRMED,ACCEPTED,FALSE_POSITIVE";

/**
 * The most findings one answer carries; a count over it is still reported.
 *
 * decisions/935-sonar-gate.md
 */
export const PAGE_SIZE = 500;

function withScope(query: URLSearchParams, scope: SonarScope): string {
  if ("pullRequest" in scope) query.set("pullRequest", String(scope.pullRequest));
  else query.set("branch", scope.branch);
  return query.toString();
}

/**
 * The issues search for a scope.
 *
 * decisions/935-sonar-gate.md
 */
export function issuesPath(projectKey: string, scope: SonarScope): string {
  const query = new URLSearchParams({
    componentKeys: projectKey,
    issueStatuses: ISSUE_STATUSES,
    ps: String(PAGE_SIZE),
  });
  return `/api/issues/search?${withScope(query, scope)}`;
}

/**
 * The two review statuses a hotspot can have. Each is asked for by name, not
 * left to the search's default: one marked safe in the interface is a waiver too.
 *
 * decisions/935-sonar-gate.md
 */
export const HOTSPOT_STATUSES = ["TO_REVIEW", "REVIEWED"] as const;

/**
 * The security hotspot search for a scope and one review status.
 *
 * decisions/935-sonar-gate.md
 */
export function hotspotsPath(
  projectKey: string,
  scope: SonarScope,
  status: (typeof HOTSPOT_STATUSES)[number]
): string {
  const query = new URLSearchParams({ projectKey, status, ps: String(PAGE_SIZE) });
  return `/api/hotspots/search?${withScope(query, scope)}`;
}

/**
 * The duplicated-line count for a scope: new lines for a pull request, every
 * line for `main`, with `new_lines` and `new_violations` to tell a count Sonar
 * left out from a missing one.
 *
 * decisions/935-sonar-gate.md
 */
export function duplicationPath(projectKey: string, scope: SonarScope): string {
  const metric = "pullRequest" in scope ? "new_duplicated_lines" : "duplicated_lines";
  const query = new URLSearchParams({
    component: projectKey,
    metricKeys: `${metric},new_lines,new_violations`,
  });
  return `/api/measures/component?${withScope(query, scope)}`;
}

/**
 * The latest analysis of `main`, whose revision says which commit was judged.
 *
 * decisions/935-sonar-gate.md
 */
export function analysisPath(projectKey: string): string {
  const query = new URLSearchParams({ project: projectKey, branch: "main", ps: "1" });
  return `/api/project_analyses/search?${query.toString()}`;
}

/**
 * What a scope is called in the check's output.
 *
 * decisions/935-sonar-gate.md
 */
export function scopeName(scope: SonarScope): string {
  if ("pullRequest" in scope) return `pull request #${scope.pullRequest}`;
  return scope.revision === undefined ? "main" : `main at ${scope.revision.slice(0, 7)}`;
}

export type Findings = { total: number; lines: string[] };

type ApiIssue = {
  component?: unknown;
  line?: unknown;
  rule?: unknown;
  message?: unknown;
  issueStatus?: unknown;
};
type ApiHotspot = {
  component?: unknown;
  ruleKey?: unknown;
  line?: unknown;
  securityCategory?: unknown;
  message?: unknown;
  status?: unknown;
  resolution?: unknown;
};

// `project:path/to/file.ts` to `path/to/file.ts:12`, or the file alone for a
// finding on no particular line.
function place(component: unknown, line: unknown): string {
  const file = typeof component === "string" ? component.slice(component.indexOf(":") + 1) : "?";
  return typeof line === "number" ? `${file}:${line}` : file;
}

function list(answer: unknown, key: "issues" | "hotspots"): { total: number; rows: unknown[] } {
  const body = answer as { total?: unknown; paging?: { total?: unknown } } & Record<
    string,
    unknown
  >;
  const rows = body?.[key];
  const total = body?.total ?? body?.paging?.total;
  if (!Array.isArray(rows) || typeof total !== "number") {
    throw new TypeError(`SonarCloud's ${key} answer has no ${key} list and total`);
  }
  return { total, rows };
}

const WAIVED: Record<string, string> = {
  ACCEPTED: " (accepted in SonarCloud)",
  FALSE_POSITIVE: " (marked false positive in SonarCloud)",
};

/**
 * One line per issue: where, which rule, what it says, and whether it was
 * waived in SonarCloud's interface.
 *
 * decisions/935-sonar-gate.md
 */
export function issueFindings(answer: unknown): Findings {
  const { total, rows } = list(answer, "issues");
  const lines = (rows as ApiIssue[]).map((issue) => {
    const waived = WAIVED[String(issue.issueStatus)] ?? "";
    return `  ${place(issue.component, issue.line)} ${String(issue.rule)}${waived}: ${String(issue.message)}`;
  });
  return { total, lines };
}

// `TO_REVIEW`, or `REVIEWED` with what the review in SonarCloud's interface
// decided: `SAFE`, `ACKNOWLEDGED` or `FIXED`.
function reviewed(hotspot: ApiHotspot): string {
  const status = String(hotspot.status);
  return typeof hotspot.resolution === "string"
    ? `${status} as ${hotspot.resolution} in SonarCloud`
    : status;
}

/**
 * One line per security hotspot: where, its rule and category, what it says,
 * and its review status, with how a review in SonarCloud's interface resolved
 * it.
 *
 * decisions/935-sonar-gate.md
 */
export function hotspotFindings(answer: unknown): Findings {
  const { total, rows } = list(answer, "hotspots");
  const lines = (rows as ApiHotspot[]).map(
    (hotspot) =>
      `  ${place(hotspot.component, hotspot.line)} ${String(hotspot.ruleKey)} (${String(hotspot.securityCategory)}, ${reviewed(hotspot)}): ${String(hotspot.message)}`
  );
  return { total, lines };
}

// One entry of the measures API's answer. An overall metric carries `value`; a
// new-code metric carries `periods`, of which SonarCloud has only the first.
type Measure = { metric?: unknown; value?: unknown; periods?: unknown };

function measure(answer: unknown, metric: string): number | null | undefined {
  const measures = (answer as { component?: { measures?: unknown } } | null)?.component?.measures;
  const found = Array.isArray(measures)
    ? (measures as Measure[]).find((candidate) => candidate.metric === metric)
    : undefined;
  if (found === undefined) return undefined;
  const periods = Array.isArray(found.periods) ? found.periods : [];
  const raw = found.value ?? (periods[0] as { value?: unknown } | undefined)?.value;
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? value : null;
}

/**
 * The duplicated-line count, 0 when Sonar left it out because a pull request
 * changed no line it analyses, which a readable `new_violations` beside it
 * shows. A count missing otherwise, or unreadable, is an error.
 *
 * decisions/935-sonar-gate.md
 */
export function duplicatedLines(answer: unknown, scope: SonarScope): number {
  const metric = "pullRequest" in scope ? "new_duplicated_lines" : "duplicated_lines";
  const value = measure(answer, metric);
  if (typeof value === "number") return value;
  const newLines = measure(answer, "new_lines");
  const nothingNew = newLines === undefined || newLines === 0;
  const answered = typeof measure(answer, "new_violations") === "number";
  if (value === undefined && "pullRequest" in scope && nothingNew && answered) return 0;
  throw new TypeError(`SonarCloud's answer has no readable ${metric}`);
}

/**
 * The commit SonarCloud's latest analysis of `main` judged.
 *
 * decisions/935-sonar-gate.md
 */
export function analysedRevision(answer: unknown): string {
  const analyses = (answer as { analyses?: unknown } | null)?.analyses;
  const revision = Array.isArray(analyses)
    ? (analyses[0] as { revision?: unknown } | undefined)?.revision
    : undefined;
  if (typeof revision !== "string")
    throw new TypeError("SonarCloud names no analysed commit of main");
  return revision;
}

export type Report = {
  issues: Findings;
  hotspots: Findings;
  duplicated: number;
  /** The commit analysed, for `main` when the commit to judge was named. */
  analysed?: string | undefined;
};

/**
 * The verdict: zero issues, zero hotspots, zero duplicated lines, and for
 * `main` an analysis of the commit named. Every finding is listed.
 *
 * decisions/935-sonar-gate.md
 */
export function verdict(scope: SonarScope, report: Report): Verdict {
  const lines = [`SonarCloud, ${scopeName(scope)}:`];
  let passed = true;

  if ("branch" in scope && scope.revision !== undefined && report.analysed !== scope.revision) {
    passed = false;
    lines.push(
      `  The latest analysis is of ${String(report.analysed).slice(0, 7)}, not ${scope.revision.slice(0, 7)}. Rerun this job once SonarCloud has analysed it; if it already has, an older commit's analysis finished after it, so rerun SonarCloud's analysis of main for ${scope.revision.slice(0, 7)} first.`
    );
  }

  for (const [name, findings] of [
    ["Issues", report.issues],
    ["Security hotspots", report.hotspots],
  ] as const) {
    // A total that disagrees with the rows sent is read as the larger.
    const count = Math.max(findings.total, findings.lines.length);
    lines.push(`${name}: ${count}`, ...findings.lines);
    if (count > findings.lines.length) {
      lines.push(`  …and ${count - findings.lines.length} more`);
    }
    if (count > 0) passed = false;
  }

  lines.push(`Duplicated lines: ${report.duplicated}`);
  if (report.duplicated > 0) passed = false;

  return { passed, lines };
}

// Decimal digits alone: `Number` would also take `0x10` and `1e2`.
const PULL = /^[1-9]\d*$/;
const COMMIT = /^[0-9a-f]{40}$/;

/**
 * The scope the command names: a pull request number, or `main` with the
 * commit it must have analysed. `null` for anything else.
 *
 * decisions/935-sonar-gate.md
 */
export function scopeFromArguments(args: readonly string[]): SonarScope | null {
  const [first, revision, ...rest] = args;
  if (rest.length > 0) return null;
  if (first === "main") {
    if (revision === undefined) return { branch: "main" };
    return COMMIT.test(revision) ? { branch: "main", revision } : null;
  }
  if (first === undefined || revision !== undefined || !PULL.test(first)) return null;
  const pullRequest = Number(first);
  return Number.isSafeInteger(pullRequest) ? { pullRequest } : null;
}
