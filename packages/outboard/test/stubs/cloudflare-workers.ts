// What `cloudflare:workers` gives a Worker, for tests outside one.
export abstract class WorkflowEntrypoint<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
