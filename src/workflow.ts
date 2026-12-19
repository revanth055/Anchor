import type { WorkflowDefinition, WorkflowHandler } from "./types.js";

/**
 * Defines a durable Anchor workflow.
 */
export function defineWorkflow<TInput = unknown, TOutput = unknown>(
  name: string,
  handler: WorkflowHandler<TInput, TOutput>
): WorkflowDefinition<TInput, TOutput> {
  if (!name || !name.trim()) {
    throw new Error("Workflow name must be a non-empty string");
  }
  return {
    name: name.trim(),
    handler
  };
}

export class WorkflowRegistry {
  private readonly workflows = new Map<string, WorkflowDefinition<any, any>>();

  register<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput>
  ): this {
    if (this.workflows.has(workflow.name)) {
      throw new Error(`Workflow "${workflow.name}" is already registered`);
    }
    this.workflows.set(workflow.name, workflow);
    return this;
  }

  registerMany(workflows: WorkflowDefinition<any, any>[]): this {
    for (const wf of workflows) {
      this.register(wf);
    }
    return this;
  }

  get(name: string): WorkflowDefinition<any, any> | undefined {
    return this.workflows.get(name);
  }

  listNames(): string[] {
    return Array.from(this.workflows.keys());
  }
}
