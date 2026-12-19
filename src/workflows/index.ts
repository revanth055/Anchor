import { WorkflowRegistry } from "../workflow.js";
import { approvalPayoutWorkflow } from "./approval-payout.js";
import { dataSyncWorkflow } from "./data-sync.js";
import { onboardingWorkflow } from "./onboarding.js";
import { orderWorkflow } from "./order.js";

export { approvalPayoutWorkflow } from "./approval-payout.js";
export { dataSyncWorkflow } from "./data-sync.js";
export { onboardingWorkflow } from "./onboarding.js";
export { createOrderWorkflow, orderWorkflow } from "./order.js";

export const builtinWorkflows = [
  orderWorkflow,
  onboardingWorkflow,
  dataSyncWorkflow,
  approvalPayoutWorkflow
];

export function createBuiltinRegistry(): WorkflowRegistry {
  return new WorkflowRegistry().registerMany(builtinWorkflows);
}
