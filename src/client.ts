import type { Clock } from "./clock.js";
import { SystemClock } from "./clock.js";
import type { AnchorRepository, ListRunsFilter } from "./db/repository.js";
import type {
  EventRecord,
  RunRecord,
  RunTimeline,
  WorkflowDefinition
} from "./types.js";

export class AnchorClient {
  private readonly clock: Clock;

  constructor(
    private readonly repository: AnchorRepository,
    clock?: Clock
  ) {
    this.clock = clock ?? new SystemClock();
  }

  async startRun<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    runId?: string
  ): Promise<RunRecord<TInput>> {
    const name = typeof workflow === "string" ? workflow : workflow.name;
    return this.repository.createRun(name, input, this.clock.now(), runId);
  }

  async sendEvent<TPayload = unknown>(
    runId: string,
    key: string,
    payload: TPayload
  ): Promise<EventRecord<TPayload>> {
    return this.repository.sendEvent(runId, key, payload, this.clock.now());
  }

  async cancelRun(runId: string, reason?: string): Promise<RunRecord> {
    return this.repository.cancelRun(runId, this.clock.now(), reason);
  }

  async retryRun(runId: string): Promise<RunRecord> {
    return this.repository.retryRun(runId, this.clock.now());
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    return this.repository.getRun(runId);
  }

  async listRuns(filter?: ListRunsFilter): Promise<RunRecord[]> {
    return this.repository.listRuns(filter);
  }

  async getRunTimeline(runId: string): Promise<RunTimeline | null> {
    return this.repository.getRunTimeline(runId);
  }
}
