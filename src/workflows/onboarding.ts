import type { Duration } from "../types.js";
import { defineWorkflow } from "../workflow.js";

export interface OnboardingInput {
  userId: string;
  email: string;
  plan: "free" | "pro" | "enterprise";
  reminderDelay?: Duration;
  verificationTimeout?: Duration;
}

export const onboardingWorkflow = defineWorkflow<
  OnboardingInput,
  {
    userId: string;
    accountId: string;
    verified: boolean;
    workspaceId: string | null;
  }
>("onboarding", async (ctx, input) => {
  const account = await ctx.step(
    "create-account",
    async (step) => ({
      accountId: `acct_${input.userId}`,
      email: input.email,
      plan: input.plan,
      idempotencyKey: step.idempotencyKey
    }),
    { retries: 2 }
  );

  await ctx.step(
    "send-welcome-email",
    async (step) => ({
      messageId: `msg_${input.userId}_${step.idempotencyKey.slice(-6)}`,
      sentTo: input.email
    }),
    { retries: 3, backoff: { initialMs: 200, multiplier: 2 } }
  );

  await ctx.sleep(input.reminderDelay ?? "500ms", "verification-grace-window");

  const verification = await ctx.waitForEvent<{ verifiedAt: string }>(
    "email_verified",
    { timeout: input.verificationTimeout ?? "48h" }
  );

  const workspace = await ctx.step(
    "provision-workspace",
    async (step) => ({
      workspaceId: `ws_${input.userId}`,
      accountId: account.accountId,
      verifiedAt: verification.verifiedAt,
      idempotencyKey: step.idempotencyKey
    }),
    { retries: 2 }
  );

  return {
    userId: input.userId,
    accountId: account.accountId,
    verified: true,
    workspaceId: workspace.workspaceId
  };
});
