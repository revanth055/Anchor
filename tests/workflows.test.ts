import { describe, expect, it } from "vitest";
import { TestHarness } from "../src/harness.js";
import { startDashboardServer } from "../src/server/api.js";
import {
  approvalPayoutWorkflow,
  createBuiltinRegistry,
  dataSyncWorkflow,
  onboardingWorkflow,
  orderWorkflow
} from "../src/workflows/index.js";

describe("Built-in workflows and Operator Dashboard API", () => {
  it("runs orderWorkflow end-to-end with sleep and approval event", async () => {
    const harness = await TestHarness.create();
    harness.register(orderWorkflow);

    const run = await harness.startRun(orderWorkflow, {
      orderId: "ord-100",
      customerId: "cust-1",
      amountCents: 2500,
      coolingOffDuration: "1h",
      approvalTimeout: "7d"
    });

    const beforeApproval = await harness.driveRun(run.id);
    expect(beforeApproval.run.status).toBe("waiting");

    await harness.sendEvent(run.id, "approval", {
      approved: true,
      approvedBy: "manager@example.com"
    });

    const completed = await harness.driveRun(run.id);
    expect(completed.run.status).toBe("completed");
    expect(completed.run.output).toMatchObject({
      orderId: "ord-100",
      approval: { approved: true, approvedBy: "manager@example.com" },
      fulfillment: { status: "fulfilled" }
    });

    await harness.close();
  });

  it("runs onboardingWorkflow, dataSyncWorkflow, and approvalPayoutWorkflow", async () => {
    const harness = await TestHarness.create();
    harness.register(onboardingWorkflow);
    harness.register(dataSyncWorkflow);
    harness.register(approvalPayoutWorkflow);

    // 1. Onboarding
    const obRun = await harness.startRun(onboardingWorkflow, {
      userId: "u-9",
      email: "u9@example.com",
      plan: "pro"
    });
    const obWait = await harness.driveRun(obRun.id);
    expect(obWait.run.status).toBe("waiting");
    await harness.sendEvent(obRun.id, "email_verified", {
      verifiedAt: "2026-12-18T00:00:00Z"
    });
    const obDone = await harness.driveRun(obRun.id);
    expect(obDone.run.status).toBe("completed");
    expect(obDone.run.output).toMatchObject({
      userId: "u-9",
      verified: true,
      workspaceId: "ws_u-9"
    });

    // 2. Data Sync
    const syncRun = await harness.startRun(dataSyncWorkflow, {
      source: "pg",
      destination: "lake",
      batches: [
        { batchId: "b1", recordCount: 10 },
        { batchId: "b2", recordCount: 25 }
      ]
    });
    const syncDone = await harness.driveRun(syncRun.id);
    expect(syncDone.run.status).toBe("completed");
    expect(syncDone.run.output).toEqual({
      source: "pg",
      destination: "lake",
      batchesSynced: 2,
      totalRecords: 35
    });

    // 3. Approval Payout (above threshold -> waits for manager_approval)
    const payRun = await harness.startRun(approvalPayoutWorkflow, {
      payoutId: "pay-7",
      recipientId: "rec-1",
      amountUsd: 3500
    });
    const payWait = await harness.driveRun(payRun.id);
    expect(payWait.run.status).toBe("waiting");
    await harness.sendEvent(payRun.id, "manager_approval", {
      approved: true,
      reviewer: "cfo"
    });
    const payDone = await harness.driveRun(payRun.id);
    expect(payDone.run.status).toBe("completed");
    expect(payDone.run.output).toMatchObject({
      payoutId: "pay-7",
      requiresApproval: true,
      approved: true
    });

    await harness.close();
  });

  it("serves the Operator Dashboard HTML and REST API", async () => {
    const harness = await TestHarness.create();
    const registry = createBuiltinRegistry();
    const { url, close } = await startDashboardServer({
      client: harness.client,
      registry,
      port: 0
    });

    try {
      const htmlRes = await fetch(`${url}/`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("Anchor");

      const wfRes = await fetch(`${url}/api/workflows`);
      const wfBody = (await wfRes.json()) as { workflows: string[] };
      expect(wfBody.workflows).toEqual(
        expect.arrayContaining(["order", "onboarding", "data-sync", "approval-payout"])
      );

      const createRes = await fetch(`${url}/api/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflow: "data-sync",
          input: {
            source: "api",
            destination: "dw",
            batches: [{ batchId: "b1", recordCount: 5 }]
          }
        })
      });
      expect(createRes.status).toBe(201);
      const { run } = (await createRes.json()) as { run: { id: string } };

      const worker = harness.createWorker("dash-worker");
      for (const wf of registry.listNames()) {
        if (!harness.registry.get(wf)) {
          harness.register(registry.get(wf)!);
        }
      }
      await worker.runSpecificOnce(run.id);

      const tlRes = await fetch(`${url}/api/runs/${run.id}`);
      expect(tlRes.status).toBe(200);
      const tl = (await tlRes.json()) as { run: { status: string }; steps: unknown[] };
      expect(tl.run.status).toBe("completed");
      expect(tl.steps).toHaveLength(3);
    } finally {
      await close();
      await harness.close();
    }
  });
});
