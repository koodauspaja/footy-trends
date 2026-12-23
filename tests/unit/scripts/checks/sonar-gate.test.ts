import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The check's entry point, imported: nothing runs unless Node was pointed at
 * the file.
 *
 * decisions/935-sonar-gate.md
 */

const { runWhenMain, startGate } = vi.hoisted(() => ({
  runWhenMain: vi.fn(),
  startGate: vi.fn(async () => 0),
}));

vi.mock("../../../../scripts/shared/entry-point", () => ({ runWhenMain }));
vi.mock("../../../../scripts/checks/sonar-gate-steps", () => ({ startGate }));

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

describe("scripts/checks/sonar-gate.ts", () => {
  it("offers itself to runWhenMain, and checks nothing by itself", async () => {
    await import("../../../../scripts/checks/sonar-gate");

    expect(runWhenMain).toHaveBeenCalledWith(
      process.argv,
      "scripts/checks/sonar-gate.ts",
      startGate
    );
    expect(startGate).not.toHaveBeenCalled();
  });

  it("names the path npm runs, so the guard can recognise it", async () => {
    const { default: packageJson } = await import("../../../../package.json");
    await import("../../../../scripts/checks/sonar-gate");

    const script = vi.mocked(runWhenMain).mock.calls[0]?.[1];

    expect(script).toBe("scripts/checks/sonar-gate.ts");
    expect(packageJson.scripts["check:sonar"]).toContain(script);
  });
});
