import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { inspect } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import Redis from "ioredis";
import postgres from "postgres";
import { EARLIEST_TASO_SEASON, tasoCategoryNamesCacheKey } from "../../src/lib/taso/taso";
import { CATEGORY_ID, COMPETITION_ID, SEASON } from "../../tests/e2e/fixtures/veikkausliiga-2017";
import { liveRunRedisUrl } from "../../tests/support/e2e-redis";
import { databaseNameFor, testDatabaseUrl } from "../../tests/support/test-database";
import {
  buildFixture,
  isProviderMatch,
  isRecorded,
  parseCategoryNames,
  type RecordedFixture,
  refuseStandInSource,
  type Selection,
  type StoredGroupTeam,
  type StoredMatch,
  type StoredZone,
  summariseChanges,
} from "./record-taso-fixture-plan";

/**
 * Records the domestic TASO answers the e2e suite's stand-in replays, from the
 * rows live runs stored in the test database and the category names cached in
 * their Redis. Reads both, writes only `tests/e2e/fixtures/taso-domestic.json.gz`.
 *
 * decisions/674-e2e-on-an-empty-database.md
 * decisions/615-e2e-own-redis.md
 */

const OUTPUT = "tests/e2e/fixtures/taso-domestic.json.gz";

/**
 * Held for the whole recording, so a second one refuses to start rather than race it.
 *
 * decisions/674-e2e-on-an-empty-database.md
 */
const LOCK = `${OUTPUT}.lock`;

async function main(): Promise<void> {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const source = testDatabaseUrl();
  refuseStandInSource(databaseNameFor(source));
  try {
    closeSync(openSync(LOCK, "wx"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(
      `${LOCK} exists: another recording is running, or one was killed; remove it if none is`
    );
  }
  try {
    await record(source);
  } finally {
    rmSync(LOCK, { force: true });
  }
}

async function record(source: string): Promise<void> {
  const selection: Selection = {
    earliestSeason: EARLIEST_TASO_SEASON,
    latestSeason: new Date().getFullYear(),
    seeded: { competitionId: COMPETITION_ID, categoryId: CATEGORY_ID, seasonId: SEASON },
  };

  const sql = postgres(source, { transform: postgres.camel });
  const redis = new Redis(liveRunRedisUrl(process.env.REDIS_URL));
  try {
    // One snapshot, so a refresh landing between the reads cannot mix two
    // versions of a season.
    const [matchRows, groupTeamRows, zoneRows] = await sql.begin(
      "read only isolation level repeatable read",
      async (tx) => [
        await tx<StoredMatch[]>`
          select competition_id, category_id, season_id, taso_match_id, group_id, group_name,
            kickoff_at, matchday, status, provider_status, winner, home_team_provider_id, home_team_name,
            away_team_provider_id, away_team_name, home_goals, away_goals, half_time_home,
            half_time_away
          from taso_matches`,
        await tx<StoredGroupTeam[]>`
          select competition_id, category_id, season_id, group_id, team_provider_id, team_name,
            starting_points, points, matches_played, matches_won, matches_tied, matches_lost,
            goals_for, goals_against, goals_diff, current_standing, final_group_standing
          from taso_group_teams
          order by id`,
        await tx<StoredZone[]>`
          select competition_id, category_id, season_id, group_id, level, team_count, label
          from taso_group_zones`,
      ]
    );
    const matches = matchRows.filter((row) => isRecorded(row, selection) && isProviderMatch(row));
    const groupTeams = groupTeamRows.filter((row) => isRecorded(row, selection));
    const zones = zoneRows.filter((row) => isRecorded(row, selection));

    const competitionIds = [
      ...new Set([...matches, ...groupTeams, ...zones].map((row) => row.competitionId)),
    ];
    const keys = competitionIds.map(tasoCategoryNamesCacheKey);
    // MGET refuses no keys; with no rows, `buildFixture` refuses the recording.
    const cached = keys.length === 0 ? [] : await redis.mget(keys);
    const categoryNames = Object.fromEntries(
      competitionIds.flatMap((id, index) => {
        const raw = cached[index];
        if (raw === null || raw === undefined) return [];
        return [[id, parseCategoryNames(tasoCategoryNamesCacheKey(id), raw)]];
      })
    );

    // The fixture being replaced: its names stand in for entries Redis has since
    // let expire, and what changes against it is printed for a person to check.
    const previous: RecordedFixture | null = existsSync(OUTPUT)
      ? JSON.parse(gunzipSync(readFileSync(OUTPUT)).toString("utf8"))
      : null;
    const fixture = buildFixture({
      matches,
      groupTeams,
      zones,
      categoryNames,
      previousNames: previous?.categories ?? {},
    });
    // Printed before the fixture is replaced, so no recording replaces it unreported.
    const changes = summariseChanges(previous, fixture).map((line) => `  ${line}\n`);
    process.stdout.write(
      changes.length === 0
        ? "No competition or category changed against the previous recording.\n"
        : ["Check before committing; against the previous recording:\n", ...changes].join("")
    );
    // Written beside the fixture, under this process's own name, and renamed
    // over it: an interrupted run leaves the old file whole, and two runs at
    // once never write the same file.
    const partial = `${OUTPUT}.${process.pid}.partial`;
    try {
      writeFileSync(partial, gzipSync(JSON.stringify(fixture)));
      renameSync(partial, OUTPUT);
    } catch (error) {
      rmSync(partial, { force: true });
      throw error;
    }
    process.stdout.write(
      `${OUTPUT}: ${matches.length} matches, ${groupTeams.length} group rows, ` +
        `${zones.length} zones, names for ${Object.keys(fixture.categories).length} competitions ` +
        `(${Object.values(categoryNames).filter((names) => Object.keys(names).length > 0).length} from Redis)\n`
    );
  } finally {
    await sql.end();
    redis.disconnect();
  }
}

try {
  await main();
} catch (error: unknown) {
  // The whole error, its cause and stack included.
  process.stderr.write(`${inspect(error)}\n`);
  process.exitCode = 1;
}
