/**
 * `npm run check:sonar -- <pull request number | main>`: fails when SonarCloud
 * reports anything over the limits for that scope. Nothing runs when this file
 * is imported.
 *
 * decisions/935-sonar-gate.md
 */
import { runWhenMain } from "../shared/entry-point";
import { startGate } from "./sonar-gate-steps";

runWhenMain(process.argv, "scripts/checks/sonar-gate.ts", startGate);
