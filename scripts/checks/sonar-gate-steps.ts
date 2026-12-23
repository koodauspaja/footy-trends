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
 * Reads the scope's issues, hotspots and duplication, and for `main` with a
 * commit named, which commit was analysed; then judges them.
 *
 * decisions/935-sonar-gate.md
 */
export async function checkGate(
  scope: SonarScope,
  projectKey: string,
  read: ReadJson
): Promise<Verdict> {
  const analysed =
    "branch" in scope && scope.revision !== undefined
      ? analysedRevision(await read(analysisPath(projectKey)))
      : undefined;

  return verdict(scope, {
    issues: issueFindings(await read(issuesPath(projectKey, scope))),
    hotspots: hotspotFindings(await read(hotspotsPath(projectKey, scope))),
    duplicated: duplicatedLines(await read(duplicationPath(projectKey, scope)), scope),
    analysed,
  });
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
 * The exit code `runWhenMain` sets.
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
