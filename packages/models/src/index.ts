// The model Outboard works with. One role, set up here and nowhere else:
//
//   the WRITER — a conversation and generation model: Outboard's built-in
//     agent, its auto-tagging and QA's proofreading. Today Anthropic's Claude,
//     Sonnet 5.5 unless OUTBOARD_WRITER names another model. Its client is
//     `writerClient()` (`@nocodesupplyco/outboard-models/writer`).
//
// A role is set up by its provider's key (the variable people already have:
// ANTHROPIC_API_KEY) and a role-named override for the model,
// `OUTBOARD_WRITER`, as `model` or `provider:model`. Every client is built
// from `writer()`; every feature asks `hasWriter()` and works without. A new
// provider for a role is one entry in PROVIDERS, its id in the role's
// `providers`, and one adapter in ./writer.ts; nothing else learns its name.

export type Role = "writer";
export type ProviderId = "anthropic";

export interface Provider {
  id: ProviderId;
  /** What the UI calls the model: "Claude". */
  name: string;
  /** The environment variable holding the key. */
  keyVar: string;
  /** The model asked for when the role's override names none. */
  defaultModel: string;
  /** Its fastest model that still writes well: what a one-turn job on a
   *  person's wait runs on (Outboard's quick path). Unset: the default. */
  quickModel?: string;
  /** An endpoint override, for providers that take one. */
  endpointVar?: string;
}

export const PROVIDERS: Record<ProviderId, Provider> = {
  anthropic: { id: "anthropic", name: "Claude", keyVar: "ANTHROPIC_API_KEY", defaultModel: "claude-sonnet-5-5", quickModel: "claude-haiku-5-5" },
};

/** The models a person may pick for a role, by provider: what an
 *  agent's form offers as its thinking or quick model. The first is
 *  the provider's default. Another id still works when written by hand. */
export const MODELS: Record<ProviderId, { id: string; name: string }[]> = {
  anthropic: [
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
  ],
};

/** A role's choices for a form: its provider's models, the role's own model first when it isn't listed, and whether it is set up. */
export function choices(role: Role): { name: string; model: string; ready: boolean; keyVar: string; models: { id: string; name: string }[] } {
  const s = setup(role);
  const listed = MODELS[s.provider];
  const models = listed.some((m) => m.id === s.model) ? listed : [{ id: s.model, name: s.model }, ...listed];
  return { name: s.name, model: s.model, ready: s.apiKey !== null, keyVar: s.keyVar, models };
}

export interface RoleSpec {
  role: Role;
  /** The variable naming the model for this role: `model` or `provider:model`. */
  overrideVar: string;
  /** The providers that can fill the role, first preferred. */
  providers: ProviderId[];
  /** What the role does, for setup copy. */
  does: string;
}

export const ROLES: Record<Role, RoleSpec> = {
  writer: { role: "writer", overrideVar: "OUTBOARD_WRITER", providers: ["anthropic"], does: "converses and writes — the panel, routines, the lint" },
};

export interface ModelSetup {
  role: Role;
  provider: ProviderId;
  /** The provider's display name, for copy. */
  name: string;
  model: string;
  /** Null when the role is not set up; every feature then stands down. */
  apiKey: string | null;
  /** The variable that would set the key, for a message that says so. */
  keyVar: string;
  endpoint?: string;
}

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** The setup for a role: which provider and model, and the key if any.
 *  The override may name the provider (`anthropic:claude-opus-5-5`); without
 *  one, the first provider whose key is set fills the role, else the
 *  role's first provider, unset. */
export function setup(role: Role): ModelSetup {
  const spec = ROLES[role];
  const override = env(spec.overrideVar);
  let providerId: ProviderId | undefined;
  let model: string | undefined;
  if (override !== undefined) {
    const colon = override.indexOf(":");
    const head = colon === -1 ? undefined : override.slice(0, colon);
    if (head !== undefined && head in PROVIDERS && spec.providers.includes(head as ProviderId)) {
      providerId = head as ProviderId;
      model = override.slice(colon + 1) || undefined;
    } else model = override;
  }
  providerId ??= spec.providers.find((id) => env(PROVIDERS[id].keyVar) !== undefined) ?? spec.providers[0]!;
  const provider = PROVIDERS[providerId];
  const endpoint = provider.endpointVar === undefined ? undefined : env(provider.endpointVar);
  return {
    role,
    provider: providerId,
    name: provider.name,
    model: model ?? provider.defaultModel,
    apiKey: env(provider.keyVar) ?? null,
    keyVar: provider.keyVar,
    ...(endpoint !== undefined ? { endpoint } : {}),
  };
}

export const writer = (): ModelSetup => setup("writer");
export const hasWriter = (): boolean => writer().apiKey !== null;
/** The writer's quick model: its provider's fastest that still writes well, else the writer's own. */
export const quickModel = (): string => PROVIDERS[writer().provider].quickModel ?? writer().model;

/** What to do about a role that is not set up: "set ANTHROPIC_API_KEY (the writer, Claude)". */
export function needs(role: Role): string {
  const s = setup(role);
  return `set ${s.keyVar} (the ${role}, ${s.name})`;
}

/** The roles as a report: a row each for the health view and a setup page. */
export function describeModels(): Record<Role, { provider: ProviderId; name: string; model: string; ready: boolean; keyVar: string; does: string }> {
  const row = (role: Role) => {
    const s = setup(role);
    return { provider: s.provider, name: s.name, model: s.model, ready: s.apiKey !== null, keyVar: s.keyVar, does: ROLES[role].does };
  };
  return { writer: row("writer") };
}
