/**
 * The check behind `npm run check:sonar`: read what SonarCloud holds for a pull
 * request or for `main`, and fail on anything at all, naming each finding. The
 * reading is injected.
 *
 * decisions/935-sonar-gate.md
 */
import { readFileSync } from "node:fs";
import {
  type Console,
  conclude,
  processConsole,
  type ReadJson,
  type Verdict,
} from "../shared/github-read";
import { parseSonarProperty } from "./coverage-gaps-plan";
import {
  analysedRevision,
  analysisPath,
  duplicatedLines,
  duplicationPath,
  type Findings,
  HOTSPOT_STATUSES,
  hotspotFindings,
  hotspotsPath,
  issueFindings,
  issuesPath,
  type SonarScope,
  scopeFromArguments,
  scopeName,
  verdict,
} from "./sonar-gate-plan";

const SONARCLOUD = "https://sonarcloud.io";

/**
 * Fetches one JSON answer from SonarCloud, with the token when there is one: the
 * project is public, so a local run needs none. A status that is not a success
 * is an error, so something unreadable never reads as something clean.
 *
 * decisions/935-sonar-gate.md
 */
export function sonarReader(token: string | undefined): ReadJson {
  return async (path: string) => {
    const response = await fetch(`${SONARCLOUD}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error(`SonarCloud answered ${response.status} for ${path}`);
    return response.json();
  };
}

/**
 * Reads the scope's issues, hotspots in both review statuses and duplication,
 * and judges them. For `main` at a named commit, the analysed commit is read
 * before and after, so a newer analysis's findings are never judged as its.
 *
 * decisions/935-sonar-gate.md
 */
export async function checkGate(
  scope: SonarScope,
  projectKey: string,
  read: ReadJson
): Promise<Verdict> {
  const judgedAtCommit = "branch" in scope && scope.revision !== undefined;
  const analysed = judgedAtCommit
    ? analysedRevision(await read(analysisPath(projectKey)))
    : undefined;

  const issues = issueFindings(await read(issuesPath(projectKey, scope)));
  const hotspots: Findings = { total: 0, lines: [] };
  for (const status of HOTSPOT_STATUSES) {
    const found = hotspotFindings(await read(hotspotsPath(projectKey, scope, status)));
    hotspots.total += found.total;
    hotspots.lines.push(...found.lines);
  }
  const duplicated = duplicatedLines(await read(duplicationPath(projectKey, scope)), scope);

  if (judgedAtCommit && analysedRevision(await read(analysisPath(projectKey))) !== analysed) {
    throw new Error("SonarCloud analysed main again while this read it. Run it again");
  }

  return verdict(scope, { issues, hotspots, duplicated, analysed });
}

/**
 * The command: arguments, environment and `sonar-project.properties` in, exit
 * code out.
 *
 * decisions/935-sonar-gate.md
 */
export async function runGate(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  properties: string,
  console: Console,
  read: (token: string | undefined) => ReadJson = sonarReader
): Promise<number> {
  const scope = scopeFromArguments(argv.slice(2));
  if (scope === null) {
    console.err("Usage: npm run check:sonar -- <pull request number | main [commit]>");
    return 1;
  }

  const [projectKey] = parseSonarProperty(properties, "sonar.projectKey");
  if (projectKey === undefined) {
    console.err("sonar-project.properties names no sonar.projectKey");
    return 1;
  }

  // `||`, not `??`: an exported but empty token is not a token.
  return conclude(console, `Could not read SonarCloud for ${scopeName(scope)}`, () =>
    checkGate(scope, projectKey, read(env.SONAR_TOKEN || undefined))
  );
}

/**
 * Runs the command on this process's arguments, environment, properties file
 * and streams, resolving to the exit code for `runWhenMain` to set.
 *
 * decisions/935-sonar-gate.md
 */
export function startGate(): Promise<number> {
  return runGate(
    process.argv,
    process.env,
    readFileSync("sonar-project.properties", "utf8"),
    processConsole()
  );
}
