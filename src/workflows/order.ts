import type { Duration } from "../types.js";
import { defineWorkflow } from "../workflow.js";

export interface OrderInput {
  orderId: string;
  customerId: string;
  amountCents: number;
  currency?: string;
  coolingOffDuration?: Duration;
  approvalTimeout?: Duration;
}

export interface OrderServices {
  chargePayment?: (params: {
    orderId: string;
    customerId: string;
    amountCents: number;
    currency: string;
    idempotencyKey: string;
  }) => Promise<{ transactionId: string; chargedAt: string }>;
  fulfillOrder?: (params: {
    orderId: string;
    transactionId: string;
    approvedBy: string;
    idempotencyKey: string;
  }) => Promise<{ fulfillmentId: string; status: "fulfilled" }>;
}

const defaultServices: Required<OrderServices> = {
  async chargePayment({ orderId, amountCents, currency, idempotencyKey }) {
    return {
      transactionId: `tx_${orderId}_${idempotencyKey.slice(-8)}`,
      chargedAt: new Date().toISOString(),
      ...({ amountCents, currency } as object)
    };
  },
  async fulfillOrder({ orderId, transactionId, idempotencyKey }) {
    return {
      fulfillmentId: `ful_${orderId}_${transactionId.slice(-6)}_${idempotencyKey.slice(-4)}`,
      status: "fulfilled"
    };
  }
};

export function createOrderWorkflow(services: OrderServices = {}) {
  const svc = { ...defaultServices, ...services };

  return defineWorkflow<
    OrderInput,
    {
      orderId: string;
      charge: { transactionId: string; chargedAt: string };
      approval: { approved: boolean; approvedBy: string };
      fulfillment: { fulfillmentId: string; status: "fulfilled" } | null;
    }
  >("order", async (ctx, input) => {
    const validated = await ctx.step("validate-order", async () => {
      if (!input.orderId || input.amountCents <= 0) {
        throw new Error(`Invalid order payload for "${input.orderId}"`);
      }
      return {
        orderId: input.orderId,
        currency: input.currency ?? "USD",
        validated: true
      };
    });

    const charge = await ctx.step(
      "charge",
      async (step) =>
        svc.chargePayment({
          orderId: input.orderId,
          customerId: input.customerId,
          amountCents: input.amountCents,
          currency: validated.currency,
          idempotencyKey: step.idempotencyKey
        }),
      {
        retries: 3,
        backoff: { initialMs: 250, multiplier: 2, maxMs: 5000 },
        timeout: "10s"
      }
    );

    await ctx.sleep(input.coolingOffDuration ?? "1s", "cooling-off-sleep");

    const approval = await ctx.waitForEvent<{
      approved: boolean;
      approvedBy: string;
    }>("approval", {
      timeout: input.approvalTimeout ?? "7d"
    });

    if (!approval.approved) {
      return {
        orderId: input.orderId,
        charge,
        approval,
        fulfillment: null
      };
    }

    const fulfillment = await ctx.step(
      "fulfill-order",
      async (step) =>
        svc.fulfillOrder({
          orderId: input.orderId,
          transactionId: charge.transactionId,
          approvedBy: approval.approvedBy,
          idempotencyKey: step.idempotencyKey
        }),
      { retries: 2 }
    );

    return {
      orderId: input.orderId,
      charge,
      approval,
      fulfillment
    };
  });
}

export const orderWorkflow = createOrderWorkflow();
