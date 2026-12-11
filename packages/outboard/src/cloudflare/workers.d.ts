// The one part of the Workers runtime's own module Outboard uses,
// declared here so Outboard needs no Cloudflare types package.
declare module "cloudflare:workers" {
  export abstract class WorkflowEntrypoint<Env = unknown, Params = unknown> {
    protected ctx: unknown;
    protected env: Env;
    constructor(ctx: unknown, env: Env);
    abstract run(event: { payload: Readonly<Params> }, step: unknown): Promise<unknown>;
  }
}
