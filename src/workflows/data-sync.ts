import { defineWorkflow } from "../workflow.js";

export interface DataSyncInput {
  source: string;
  destination: string;
  batches: Array<{ batchId: string; recordCount: number }>;
}

export const dataSyncWorkflow = defineWorkflow<
  DataSyncInput,
  {
    source: string;
    destination: string;
    batchesSynced: number;
    totalRecords: number;
  }
>("data-sync", async (ctx, input) => {
  const plan = await ctx.step("plan-sync", async () => ({
    batchCount: input.batches.length,
    totalRecords: input.batches.reduce((acc, b) => acc + b.recordCount, 0)
  }));

  let syncedRecords = 0;
  for (let i = 0; i < input.batches.length; i++) {
    const batch = input.batches[i];
    const res = await ctx.step(
      `sync-batch:${batch.batchId}`,
      async (step) => ({
        batchId: batch.batchId,
        recordsWritten: batch.recordCount,
        destination: input.destination,
        idempotencyKey: step.idempotencyKey
      }),
      {
        retries: 3,
        backoff: { initialMs: 100, multiplier: 2, maxMs: 2000 },
        timeout: "30s"
      }
    );
    syncedRecords += res.recordsWritten;
  }

  await ctx.step("finalize-sync", async (step) => ({
    source: input.source,
    destination: input.destination,
    expectedRecords: plan.totalRecords,
    syncedRecords,
    idempotencyKey: step.idempotencyKey
  }));

  return {
    source: input.source,
    destination: input.destination,
    batchesSynced: input.batches.length,
    totalRecords: syncedRecords
  };
});
