import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkGate,
  runGate,
  sonarReader,
  startGate,
} from "../../../../scripts/checks/sonar-gate-steps";
import type { ReadJson } from "../../../../scripts/shared/github-read";

/**
 * The sequence behind `npm run check:sonar`, with SonarCloud's answers
 * injected: what is read for each scope, what is refused, and the exit code.
 *
 * decisions/935-sonar-gate.md
 */

const KEY = "koodauspaja_footy-trends";
const PROPERTIES = `sonar.organization=koodauspaja\nsonar.projectKey=${KEY}\n`;
const COMMIT = "20b7883c656ada6c59d290946f3bafd253cae885";

const NO_ISSUES = { total: 0, issues: [] };
const NO_HOTSPOTS = { paging: { total: 0 }, hotspots: [] };
const NO_DUPLICATION = {
  component: {
    measures: [
      { metric: "duplicated_lines", value: "0" },
      { metric: "new_duplicated_lines", periods: [{ value: "0" }] },
    ],
  },
};

// Answers by the API endpoint a path asks, whatever its query.
function reader(answers: Record<string, unknown>): ReadJson & { asked: string[] } {
  const asked: string[] = [];
  const read = async (path: string) => {
    asked.push(path);
    const endpoint = path.split("?")[0] ?? path;
    if (!(endpoint in answers)) throw new Error(`nothing for ${endpoint}`);
    return answers[endpoint];
  };
  return Object.assign(read, { asked });
}

const CLEAN = {
  "/api/issues/search": NO_ISSUES,
  "/api/hotspots/search": NO_HOTSPOTS,
  "/api/measures/component": NO_DUPLICATION,
  "/api/project_analyses/search": { analyses: [{ revision: COMMIT }] },
};

function consoleSpy() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out: (line: string) => out.push(line),
    err: (line: string) => err.push(line),
    lines: { out, err },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sonarReader", () => {
  it("asks SonarCloud with the token", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ total: 0 }), { status: 200 }));

    expect(await sonarReader("token")("/api/issues/search?x=1")).toEqual({ total: 0 });
    expect(fetchSpy).toHaveBeenCalledWith("https://sonarcloud.io/api/issues/search?x=1", {
      headers: { Authorization: "Bearer token" },
    });
  });

  it("asks without a token when there is none: the project is public", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}", { status: 200 }));

    await sonarReader(undefined)("/api/x");
    expect(fetchSpy).toHaveBeenCalledWith("https://sonarcloud.io/api/x", { headers: {} });
  });

  it("throws with the status, so an unreadable answer never reads as clean", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 401 }));

    await expect(sonarReader("token")("/api/x")).rejects.toThrow(
      "SonarCloud answered 401 for /api/x"
    );
  });
});

describe("checkGate", () => {
  it("reads a pull request's issues, hotspots in each review status and duplication, and no analysis", async () => {
    const read = reader(CLEAN);

    expect((await checkGate({ pullRequest: 934 }, KEY, read)).passed).toBe(true);
    expect(read.asked.map((path) => path.split("?")[0])).toEqual([
      "/api/issues/search",
      "/api/hotspots/search",
      "/api/hotspots/search",
      "/api/measures/component",
    ]);
    expect(
      read.asked
        .filter((path) => path.includes("status="))
        .map((path) => /status=(\w+)/.exec(path)?.[1])
    ).toEqual(["TO_REVIEW", "REVIEWED"]);
  });

  it.each(["TO_REVIEW", "REVIEWED"])(
    "fails on a hotspot found only among those %s",
    async (status) => {
      const found = {
        paging: { total: 1 },
        hotspots: [
          {
            component: `${KEY}:a.ts`,
            line: 1,
            ruleKey: "r",
            securityCategory: "c",
            status,
            message: "m",
          },
        ],
      };
      const read: ReadJson = async (path) =>
        path.includes(`status=${status}`) ? found : reader(CLEAN)(path);

      const result = await checkGate({ pullRequest: 934 }, KEY, read);

      expect(result.passed).toBe(false);
      expect(result.lines).toContain("Security hotspots: 1");
    }
  );

  it("reads which commit was analysed before the findings and again after, when main is judged at one", async () => {
    const read = reader(CLEAN);

    expect((await checkGate({ branch: "main", revision: COMMIT }, KEY, read)).passed).toBe(true);
    expect(read.asked[0]?.split("?")[0]).toBe("/api/project_analyses/search");
    expect(read.asked.at(-1)?.split("?")[0]).toBe("/api/project_analyses/search");
  });

  it("refuses findings read while SonarCloud analysed main again", async () => {
    let analyses = 0;
    const read: ReadJson = async (path) => {
      if (!path.startsWith("/api/project_analyses/search")) return reader(CLEAN)(path);
      analyses += 1;
      return { analyses: [{ revision: analyses === 1 ? COMMIT : "b".repeat(40) }] };
    };

    await expect(checkGate({ branch: "main", revision: COMMIT }, KEY, read)).rejects.toThrow(
      "SonarCloud analysed main again while this read it. Run it again"
    );
  });

  it("fails main analysed at another commit", async () => {
    const read = reader({
      ...CLEAN,
      "/api/project_analyses/search": { analyses: [{ revision: "a".repeat(40) }] },
    });

    expect((await checkGate({ branch: "main", revision: COMMIT }, KEY, read)).passed).toBe(false);
  });
});

describe("runGate", () => {
  it("refuses arguments it cannot read, saying how to call it", async () => {
    const spy = consoleSpy();

    expect(
      await runGate(["node", "script", "nope"], {}, PROPERTIES, spy, () => reader(CLEAN))
    ).toBe(1);
    expect(spy.lines.err).toEqual([
      "Usage: npm run check:sonar -- <pull request number | main [commit]>",
    ]);
  });

  it("refuses properties that name no project", async () => {
    const spy = consoleSpy();

    expect(await runGate(["node", "script", "main"], {}, "sonar.organization=x\n", spy)).toBe(1);
    expect(spy.lines.err).toEqual(["sonar-project.properties names no sonar.projectKey"]);
  });

  it("passes with the report on stdout, handing the token to the reader", async () => {
    const spy = consoleSpy();
    const tokens: (string | undefined)[] = [];
    const read = (token: string | undefined) => {
      tokens.push(token);
      return reader(CLEAN);
    };

    expect(
      await runGate(["node", "script", "934"], { SONAR_TOKEN: "t" }, PROPERTIES, spy, read)
    ).toBe(0);
    expect(spy.lines.out[0]).toBe("SonarCloud, pull request #934:");
    expect(tokens).toEqual(["t"]);
  });

  it("treats an empty token as none", async () => {
    const tokens: (string | undefined)[] = [];
    const read = (token: string | undefined) => {
      tokens.push(token);
      return reader(CLEAN);
    };

    await runGate(["node", "script", "main"], { SONAR_TOKEN: "" }, PROPERTIES, consoleSpy(), read);
    expect(tokens).toEqual([undefined]);
  });

  it("fails with every finding on stderr", async () => {
    const spy = consoleSpy();
    const read = reader({
      ...CLEAN,
      "/api/issues/search": {
        total: 1,
        issues: [
          {
            component: `${KEY}:src/db/migrate.ts`,
            line: 53,
            rule: "typescript:S7785",
            message: "Top-level await.",
            issueStatus: "OPEN",
          },
        ],
      },
    });

    expect(await runGate(["node", "script", "main"], {}, PROPERTIES, spy, () => read)).toBe(1);
    expect(spy.lines.err).toContain("  src/db/migrate.ts:53 typescript:S7785: Top-level await.");
  });

  it("fails, naming the scope, when SonarCloud cannot be read", async () => {
    const spy = consoleSpy();
    const read = reader({});

    expect(await runGate(["node", "script", "934"], {}, PROPERTIES, spy, () => read)).toBe(1);
    expect(spy.lines.err).toEqual([
      "Could not read SonarCloud for pull request #934: nothing for /api/issues/search",
    ]);
  });
});

describe("startGate", () => {
  it("wires the process's own argv, the repository's properties and the streams", async () => {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    vi.spyOn(process, "argv", "get").mockReturnValue(["node", "script"]);

    expect(await startGate()).toBe(1);
    expect(written.join("")).toContain("Usage: npm run check:sonar");
  });

  it("reads the project key from sonar-project.properties", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process, "argv", "get").mockReturnValue(["node", "script", "934"]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
      const endpoint = String(url).replace("https://sonarcloud.io", "").split("?")[0] ?? "";
      const answer = CLEAN[endpoint as keyof typeof CLEAN];
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
    });

    expect(await startGate()).toBe(0);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(`componentKeys=${KEY}`);
  });
});
