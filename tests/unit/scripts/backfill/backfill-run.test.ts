import { readFileSync } from "node:fs";
import path from "node:path";
import { ScriptTarget } from "typescript/ast";
import { API } from "typescript/sync";
import { afterAll, describe, expect, it } from "vitest";
import { canSkip } from "../../../../scripts/backfill/backfill-plan";

/**
 * The backfill's two choices that no pure helper can see, read from its source:
 * where the current TASO season comes from, and what `--refetch` stops it
 * skipping.
 *
 * decisions/219-backfill-season-from-the-provider.md
 * decisions/011-current-season-discovery.md
 * decisions/036-halftime-comebacks.md
 * decisions/628-zeroed-continuation-tables.md
 * decisions/063-competition-zones.md
 * decisions/744-typescript-7-1.md
 */

const RAW = readFileSync(
  path.join(process.cwd(), "scripts", "backfill", "backfill-run.ts"),
  "utf8"
);

const compiler = new API();
afterAll(() => compiler.close());

// Comments stripped, so the guards below match code and not the prose naming
// what they forbid. `target` is the enum's number: a string one stops the
// compiler process instead of returning an error.
function withoutComments(source: string): string {
  return compiler.transpileModule(source, {
    compilerOptions: { removeComments: true, target: ScriptTarget.ESNext },
  }).outputText;
}

const SOURCE = withoutComments(RAW);

// The backfill must take the current TASO season from the provider, as the app does,
// and not from the clock. No test of the pure helpers can see that, because they are
// handed the season: the choice is made at the call site, so this reads the source.
describe("the backfill's current TASO season", () => {
  it("comes from the provider", () => {
    expect(SOURCE).toContain("getCurrentSeason");
  });

  // `resolveTasoSeasonContext` is what the app uses, and the wrong tool here: it
  // also computes `defaultSeason`, which syncs a season to learn whether it has
  // matches. Thirteen of those turn a discovery step into a second backfill.
  it("does not reach for the app's heavier season-context helper", () => {
    expect(SOURCE).not.toContain("resolveTasoSeasonContext");
  });

  // Discovery is competition-agnostic, so asking once and flooring per
  // competition is both correct and one request, not thirteen.
  it("discovers once, outside the competition loop", () => {
    const occurrences = SOURCE.match(/getCurrentSeason\(\)/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  // A failed discovery must not fall back to a guess: backfilling the wrong
  // range is worse than not backfilling, and silently wrong is the failure
  // this whole issue is about.
  it("refuses to guess when discovery fails", () => {
    expect(SOURCE).toMatch(/discovered === null/);
  });

  // `getCurrentSeason` has two failure shapes: null when TASO publishes no seasons,
  // and a throw on a network or HTTP error. Handling only the first sends an outage
  // to the top-level handler, losing the refusal and the run summary with it.
  it("catches a thrown discovery failure, not only a null one", () => {
    expect(SOURCE).toMatch(/try\s*\{[^}]*getCurrentSeason[^}]*\}\s*catch/s);
  });

  it("is not taken from the clock", () => {
    // The clock expression itself, and any near relative of it.
    expect(SOURCE).not.toMatch(/new Date\(\)\.getUTCFullYear\(\)/);
    expect(SOURCE).not.toMatch(/new Date\(\)\.getFullYear\(\)/);
  });

  it("is paced like every other TASO call, since discovery reaches the provider", () => {
    expect(SOURCE).toMatch(/taso\(\(\)\s*=>\s*getCurrentSeason/);
  });
});

// Why the input matters, stated as behaviour: the consequence of the guard
// above, and true whichever season source is used.
describe("canSkip at a year boundary", () => {
  // TASO publishes 2027 in December 2026, or runs 2026 past New Year. The two
  // answers below are for the *same* stored season, and they differ.
  it("treats a stored season as finished when the clock is ahead of the provider", () => {
    expect(canSkip(380, 2026, 2027)).toBe(true);
  });

  it("keeps refreshing that same season when the provider is the source", () => {
    expect(canSkip(380, 2026, 2026)).toBe(false);
  });

  // The reverse disagreement: the clock has rolled over but TASO has not.
  it("skips a season the provider still considers current, if the clock leads", () => {
    expect(canSkip(120, 2026, 2027)).toBe(true);
    expect(canSkip(120, 2026, 2026)).toBe(false);
  });
});

// `--refetch` is for a column added after production was filled: every stored season is
// complete by the old definition and empty by the new, so the ordinary run skips them
// all. Read from the source, because the choice is made at each skip site.
describe("the backfill's refetch flag", () => {
  it("guards every skip check, so a refetch run fetches what is stored", () => {
    const guarded = SOURCE.match(/!refetch\s*&&\s*\(?await already/g) ?? [];

    // The three: football-data's matches, TASO's matches, TASO's groups.
    expect(guarded).toHaveLength(3);
  });

  it("leaves no skip check unguarded", () => {
    const all = SOURCE.match(/await already[A-Za-z]*\(/g) ?? [];
    const guarded = SOURCE.match(/!refetch\s*&&\s*\(?await already/g) ?? [];

    expect(all).toHaveLength(guarded.length);
  });

  it("reaches both halves of the run", () => {
    expect(SOURCE).toMatch(/backfillFootballData\([^)]*refetch/);
    expect(SOURCE).toMatch(/backfillTaso\([^)]*refetch/);
  });

  it("is off unless asked for, so an ordinary run keeps its skips", () => {
    expect(SOURCE).toMatch(/refetch\s*=\s*false/);
  });

  // The entry point is the other half of the same wiring: a flag parsed and not
  // passed on would leave every assertion above true and the run unchanged.
  it("is read from the command line and handed to the run", () => {
    const entryPoint = withoutComments(
      readFileSync(path.join(process.cwd(), "scripts", "backfill", "backfill.ts"), "utf8")
    );

    expect(entryPoint).toMatch(/refetch\s*=\s*args\.includes\("--refetch"\)/);
    expect(entryPoint).toMatch(/backfill\(\{[^}]*refetch/);
  });
});

// A refetch replaces every stored group row with what TASO serves today, with
// nobody shown a diff. The starting points are the one thing in those rows the
// matches cannot give back, so the script asks the sync to carry them.
describe("the backfill's group standings", () => {
  it("carries stored starting points into a group TASO now serves as unplayed", () => {
    expect(SOURCE).toMatch(/synchronizeGroupTeams\([^)]*carryStartingPoints:\s*true/s);
  });
});

describe("the backfill's zone levels", () => {
  it("writes a refetched season's levels with its group rows", () => {
    expect(SOURCE).toMatch(
      /const levels = normalizeGroupLevels\(groups, categoryId, competitionId, seasonId\)/
    );
    expect(SOURCE).toMatch(
      /synchronizeGroupTeams\(categoryId, competitionId, seasonId, teams, levels,/
    );
  });

  it("empties the levels with the other tables on a reset", () => {
    expect(SOURCE).toMatch(/tx\.delete\(tasoGroupTeams\);\s*await tx\.delete\(tasoGroupZones\);/);
  });

  it("runs the zone backfill on its own pacer and fails the run on a season it could not read", () => {
    const zones = SOURCE.slice(SOURCE.indexOf("async function backfillZoneLevels"));

    expect(zones).toMatch(/backfillZones\(createPacer\(ZONE_BACKFILL_PER_MINUTE\), out\)/);
    expect(zones).toMatch(/result\.failed\.length === 0 \? 0 : 1/);
    // Nothing of the full run: no match or team-row writer, no reset.
    expect(zones).not.toMatch(/synchronizeGroupTeams|synchronizeTasoMatches|tx\.delete/);
  });

  it("closes the database and Redis after the zone backfill, whatever happened", () => {
    const zones = SOURCE.slice(SOURCE.indexOf("async function backfillZoneLevels"));

    expect(zones).toMatch(/finally\s*\{[^}]*closeDatabase\(\), redis\.quit\(\)/s);
  });
});

describe("the backfill's entry point", () => {
  const ENTRY = withoutComments(
    readFileSync(path.join(process.cwd(), "scripts", "backfill", "backfill.ts"), "utf8")
  );

  it("hands --zones to the zone backfill and returns before the full run", () => {
    const zones = ENTRY.slice(
      ENTRY.indexOf('args.includes("--zones")'),
      ENTRY.indexOf("resetArg !== undefined")
    );

    // Its result is the exit code: a season it could not read fails the run.
    expect(zones).toMatch(/process\.exitCode = await backfillZoneLevels\(\);\s*return;/);
    expect(zones).not.toContain("backfill({");
  });

  it("refuses --zones beside a flag that rewrites or deletes, before loading the work", () => {
    const zones = ENTRY.slice(ENTRY.indexOf('args.includes("--zones")'));

    expect(zones.indexOf("zonesConflict(args)")).toBeGreaterThan(-1);
    expect(zones.indexOf("zonesConflict(args)")).toBeLessThan(
      zones.indexOf('import("./backfill-run")')
    );
    const refusal = zones.slice(0, zones.indexOf('import("./backfill-run")'));
    expect(refusal).toMatch(/conflict !== null\)\s*\{.*process\.exitCode = 1;\s*return;/s);
  });

  it("reads --zones only after the target database is settled", () => {
    expect(ENTRY.indexOf("process.env.DATABASE_URL = connectionString")).toBeLessThan(
      ENTRY.indexOf('args.includes("--zones")')
    );
  });
});
