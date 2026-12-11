# @nocodesupplyco/outboard-models

The models Outboard works with, set up once from environment variables
and built into a client nowhere else. One role today:

| Role | Does | Provider today | Key | Model override |
|---|---|---|---|---|
| **writer** | Converses and writes: Outboard's built-in agent, its auto-tagging and QA's proofreading | Anthropic's Claude, `claude-sonnet-5-5` by default | `ANTHROPIC_API_KEY` | `OUTBOARD_WRITER` = `model` or `provider:model` |

Every feature asks `hasWriter()` and works without the model. Nothing outside this package reads those variables.

## The writer's client

```ts
import { writerClient } from "@nocodesupplyco/outboard-models/writer";

const writer = writerClient(); // null when ANTHROPIC_API_KEY isn't set
const text = await writer?.complete({ system, user, maxTokens: 4000, effort: "low" });
const reply = await writer?.turn({ system, messages, tools, effort: "medium" });
```

- `complete`: one prompt in, one text reply out. Outboard's tagging (low
  effort), QA's proofreading (low).
  A policy refusal throws `WriterDeclined`.
- `turn`: one turn of a tool conversation. Outboard's built-in agent calls it
  in a loop at medium effort. The conversation is held in the Messages
  API's shape (`Anthropic.MessageParam[]`, re-exported here as a type);
  that shape is the agent's wire format.

Requests carry no `temperature`, `top_p` or `top_k`: current Claude models
take only their defaults and answer anything else with a 400. `effort` is
the one dial, and `maxTokens` leaves room for the model's own thinking.

A policy decline reruns on another model inside the same call:
on a model with a server-side fallback (Sonnet 5.5, Opus 5 and 5.5, Fable
5 and 5.1) the request carries `fallbacks: "default"` under the
`server-side-fallback-2026-07-01` beta, and Anthropic picks the model for
the decline's category — on Sonnet 5.5, "cyber" and "frontier_llm"
declines rerun on Sonnet 5. The reply comes back from that model, its
`fallback` marker blocks dropped; a decline the fallback doesn't cover
("bio", "reasoning_extraction", "general_harms") is still a refusal:
`complete` throws `WriterDeclined`, and the agent says in the thread that
someone on the team needs to take the request.

`MODELS` and `choices(role)` list the models a form offers for each role, and `quickModel()` names the
writer's fastest that still writes well: what Outboard's quick path, one
turn on a person's wait, runs on.

## Using another provider

There are two ways to bring a model from another vendor, such as OpenAI.

**1. No code: run the other vendor's agent over MCP.** Outboard's queue is
open to any coding agent that connects to an MCP server over HTTP. Set the
agent's `"runtime": "session"` in `outboard.json`, mint a token with
`outboard token --agent <id>`, and point the agent's MCP client at
`<site>/outboard/mcp` with the header `Authorization: Bearer <token>`. It
works the queue with Outboard's `queue`, `get_request`, `start`, `reply` and
`capture` tools and commits through its own checkout. Outboard's auto-tagging
and QA's proofreading still need a writer; without one, a keyword tagger
tags comments and QA skips spelling.

**2. Built in: give the writer another provider.** Three edits, all in this
package; nothing in Outboard changes.

1. **`src/index.ts`, `PROVIDERS`:** add a row, e.g.
   `openai: { id: "openai", name: "GPT", keyVar: "OPENAI_API_KEY", defaultModel: "<a model id>" }`,
   and add `"openai"` to the `ProviderId` union.
2. **`src/index.ts`, `ROLES.writer.providers`:** add `"openai"`. The first
   provider whose key is set fills the role; `OUTBOARD_WRITER=openai:<model>`
   picks it explicitly.
3. **`src/writer.ts`, `ADAPTERS`:** add an adapter, a function from the
   setup (model, key) to `{ model, complete, turn }`. Use the vendor's own
   SDK, imported lazily, as the Anthropic adapter does.

`complete` is a plain text call. `turn` translates the conversation each
way:

| Outboard's wire format (Messages API) | What the adapter does with it |
|---|---|
| `system`: text blocks (`cache_control` may be set) | The provider's system or instructions text; drop `cache_control` |
| `tools`: `{ name, description, input_schema }` | The provider's function tools; `input_schema` is JSON Schema |
| user `text` and base64 `image` blocks | The provider's text and image inputs |
| assistant `tool_use` `{ id, name, input }` | The provider's tool call, keeping its call id as `id` |
| user `tool_result` `{ tool_use_id, content, is_error }` | The provider's tool output for that call id; `content` is a string or text and image blocks |
| assistant blocks the provider didn't produce (e.g. `thinking`) | Skip them on the way out |
| The reply | A `Message` whose `content` holds `text` and `tool_use` blocks, and `stop_reason` `tool_use`, `end_turn`, `max_tokens` or `refusal` |

A refusal fallback is the provider's own business: an adapter retries
where its provider offers that, and otherwise returns `refusal`.

The agent appends each reply's `content` to the conversation unchanged and
never edits an earlier turn, so an adapter may keep the provider's own
reasoning items in blocks it recognises on the next turn. `effort` maps to
the provider's reasoning-effort setting, if it has one. A test like
`test/writer.test.ts`, answering the provider's HTTP calls with a stub
`fetch`, pins down what the adapter sends.
