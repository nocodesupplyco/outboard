// @nocodesupplyco/outboard/cloudflare/agent — the built-in agent's runs on a Worker:
// each a Workflow instance of its own, so a second comment's run
// starts beside the first's. A module apart from `@nocodesupplyco/outboard/cloudflare`
// because it imports the Workers runtime's own `cloudflare:workers`, which
// nothing outside a Worker can load (the Astro instance imports the rest).
//
//   // src/worker.ts
//   export { OutboardAgent } from "@nocodesupplyco/outboard/cloudflare/agent";

import { WorkflowEntrypoint } from "cloudflare:workers";
import { workAgentJob, type AgentJob, type OutboardEnv } from "./index.js";

interface WorkflowStep {
  do<T>(name: string, config: { retries?: { limit: number; delay: string | number; backoff?: "constant" | "linear" | "exponential" }; timeout?: string | number }, run: () => Promise<T>): Promise<T>;
}

/** One of the built-in agent's runs. Export it from the Worker, as
 *  wrangler.jsonc's `class_name` names it. A run that fails is tried twice
 *  more. */
export class OutboardAgent extends WorkflowEntrypoint<OutboardEnv, AgentJob> {
  async run(event: { payload: Readonly<AgentJob> }, step: WorkflowStep): Promise<void> {
    const job = event.payload ?? {};
    if (typeof job.thread !== "string" && !job.slack) return;
    await step.do(typeof job.thread === "string" ? `work ${job.thread}` : "answer Slack", { retries: { limit: 2, delay: "5 seconds", backoff: "constant" }, timeout: "15 minutes" }, async () => {
      await workAgentJob(this.env, job);
      return null;
    });
  }
}
