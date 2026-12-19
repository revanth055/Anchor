import { describe, expect, it } from "vitest";
import { TestHarness } from "../src/harness.js";
import { defineWorkflow } from "../src/workflow.js";

describe("Performance NFR", () => {
  it("completes 100 trivial steps in under 5 seconds", async () => {
    const harness = await TestHarness.create();

    const wf = defineWorkflow("hundred-steps", async (ctx) => {
      let sum = 0;
      for (let i = 0; i < 100; i++) {
        sum += await ctx.step(`step-${i}`, () => 1);
      }
      return sum;
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});

    const start = performance.now();
    const res = await harness.driveRun(run.id);
    const elapsedMs = performance.now() - start;

    expect(res.run.status).toBe("completed");
    expect(res.run.output).toBe(100);
    expect(res.timeline.steps).toHaveLength(100);
    expect(elapsedMs).toBeLessThan(5_000);

    await harness.close();
  });
});
