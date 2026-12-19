import type { Duration } from "../types.js";
import { defineWorkflow } from "../workflow.js";

export interface PayoutInput {
  payoutId: string;
  recipientId: string;
  amountUsd: number;
  manualThresholdUsd?: number;
  approvalTimeout?: Duration;
}

export const approvalPayoutWorkflow = defineWorkflow<
  PayoutInput,
  {
    payoutId: string;
    riskScore: number;
    requiresApproval: boolean;
    approved: boolean;
    transferId: string | null;
  }
>("approval-payout", async (ctx, input) => {
  const threshold = input.manualThresholdUsd ?? 1000;

  const risk = await ctx.step("risk-check", async () => {
    const score = input.amountUsd > 5000 ? 75 : input.amountUsd > threshold ? 45 : 10;
    return {
      riskScore: score,
      requiresApproval: input.amountUsd >= threshold
    };
  });

  let approved = true;
  if (risk.requiresApproval) {
    const decision = await ctx.waitForEvent<{
      approved: boolean;
      reviewer: string;
    }>("manager_approval", {
      timeout: input.approvalTimeout ?? "7d"
    });
    approved = decision.approved;
  }

  if (!approved) {
    await ctx.step("notify-rejected", async () => ({
      payoutId: input.payoutId,
      notified: true
    }));
    return {
      payoutId: input.payoutId,
      riskScore: risk.riskScore,
      requiresApproval: risk.requiresApproval,
      approved: false,
      transferId: null
    };
  }

  const transfer = await ctx.step(
    "execute-payout",
    async (step) => ({
      transferId: `tr_${input.payoutId}_${step.idempotencyKey.slice(-6)}`,
      amountUsd: input.amountUsd,
      recipientId: input.recipientId
    }),
    { retries: 3, backoff: { initialMs: 300, multiplier: 2 } }
  );

  return {
    payoutId: input.payoutId,
    riskScore: risk.riskScore,
    requiresApproval: risk.requiresApproval,
    approved: true,
    transferId: transfer.transferId
  };
});
