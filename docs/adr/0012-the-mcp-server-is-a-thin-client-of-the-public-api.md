# 12. The MCP server is a thin client of the public API

Date: 2026-10-07

Status: Accepted

## Context

ADR-0009 built the public API so that an MCP server could sit on top of it. ROADMAP § 3.2
records two earlier findings:

- **Auth0 cannot be the authorization server for a spec-conformant MCP client.** It ignores
  the RFC 8707 `resource` parameter.
- **A Personal Access Token avoids the problem.** It works everywhere, including the default
  deployment with auth off.

The MCP specification has moved since then. Version 2026-07-28 is current, and the official
TypeScript SDK v2 (`@modelcontextprotocol/server`) implements it. Four facts from it shape
this decision:

- **Authorization is optional in the spec.** A stdio server SHOULD take credentials from its
  environment. An HTTP server that does authorize SHOULD be an OAuth 2.1 resource server. A
  static bearer token is legal but is not OAuth-conformant.
- **HTTP+SSE is deprecated.** Streamable HTTP is a single endpoint that is stateless since
  2026-07-28: no sessions, no resumable streams. SSE survives only as a reply format for one
  request. It is a transport, not an authentication method.
- **Tool annotations are hints with unsafe defaults.** `destructiveHint` and `openWorldHint`
  default to true, so every tool must set all four annotations.
- **Sampling, roots and logging are deprecated.** Elicitation now runs over
  multi-round-trip requests, and the client must declare support for it.

What clients support today:

- **Claude Code** handles stdio with environment variables, and remote HTTP with an
  `Authorization` header.
- **Claude Desktop** handles stdio with `env` reliably. Request headers on remote connectors
  are a limited beta.

## Decision

**A separate package, `packages/mcp`, in this repository.** It talks to Khipu only through
the public API over HTTP, authenticated with a Personal Access Token. It never imports
application code. Its types are generated from `api/openapi.yaml`. A change to the spec and
the matching MCP change therefore land in one pull request, and the API's contract,
Permissions and audit apply to every tool call. If MCP can do something, the API can too.

**Authentication is the token, on both transports.**

- **stdio first.** The client launches the server with `KHIPU_URL` and `KHIPU_TOKEN` in its
  environment. This works on every client today.
- **Streamable HTTP second.** It is stateless, and the caller's PAT arrives as
  `Authorization: Bearer` and is forwarded to the API.

Forwarding the token is not the token passthrough the spec forbids. A Khipu PAT is issued for
Khipu, and the MCP server is a Khipu component. The HTTP mode validates `Host` and `Origin`,
and binds to localhost unless configured otherwise. OAuth waits until Auth0 supports RFC 8707,
or until a shim earns its attack surface.

**A curated tool surface, shaped by task.** 42 tools, not one per operation. The first
estimate was about 25; it grew because every tool was named by a ticket (a read a person
asked for, a write a person needed), not because operations were mirrored one to one. It is
still curated: the API has 155 operations, and a model picks well from a short list with good
descriptions and badly from 155. Each tool:

- is a thin call to one or two API operations;
- carries an `outputSchema` that mirrors the API's own wire shapes, so a figure stays `KNOWN`
  with provenance or `WITHHELD` with a reason, and is never a bare number;
- returns `structuredContent` and a one-line text summary;
- sets all four annotations explicitly. `openWorldHint` is false, because the tool only talks
  to the owner's own instance.

Names are `snake_case` verbs (`get_net_worth`, `search_transactions`). The tool list is
filtered by the token's Permissions, which the spec allows, so an agent never sees a tool it
would be refused. That needs an introspection read of the token's own Permissions and expiry,
which the API gains as `GET /token`.

**Every write is dry-run first, then confirmed.**

1. A write tool called without `confirm` runs the API with `dry_run=true`. It returns the
   preview and a confirmation handle.
2. Calling the same tool with `confirm: <handle>` commits the write.

The handle is self-contained, because the HTTP mode is stateless. It holds the operation, a
hash of the parameters, an `Idempotency-Key` and an expiry, signed with an HMAC keyed by the
caller's own token. It confirms only that exact write, by that token, once, within minutes.
Changing any parameter invalidates it. The commit sends the same `Idempotency-Key`, so a
retried confirm cannot write twice.

A handle lives 10 minutes, whichever tool issued it (`import_statement` takes the shorter of
that and its staged import's hour), and its HMAC key is HKDF-SHA256 derived from the token,
not the token itself. The API keeps an `Idempotency-Key` for 24 hours. The invariant is that
a handle's life is shorter than the key's retention, so a confirmed handle can never write
twice: by the time the key is forgotten, the handle is already dead.

**Three kinds of tool start work without the preview step**: `start_sync`, `refresh_prices`
and the `suggest_*` tools. They change no figure the owner has recorded. A sync or a price
refresh fetches what the source holds anyway, and a suggestion only proposes (a Rule or a
grouping the owner still approves: the model proposes and never assigns), so a
preview would show nothing the owner could decide on. `suggest_*` is different in one way
that is why it is gated: it sends merchant strings from the owner's transactions to the
owner's own model provider, and the provider bills for it. That is why it needs
`khipu.ai.write` granted explicitly, and a `khipu.read` token never reaches it.

Write tools set `destructiveHint` as the operation warrants. Where the client declares
elicitation, a later revision may ask the human directly. The two-call shape is the fallback
that always works.

**Errors are results, not protocol faults.** An API Problem JSON becomes an `isError` result.
It carries the problem's title and detail, and, on a 403, the missing Permission. The model
can then correct itself or tell the owner what to grant.

**No sampling, roots or logging.** All three are deprecated. **No resources or prompts** in
the first release. Tools cover the use cases, and resources can come later if a client
benefits.

## Consequences

- **The API gains `GET /token`,** a read of the calling token's name, Permissions and expiry.
- **The MCP package is tested against the real dispatcher.** Its HTTP client accepts an
  injected `fetch`, and the tests pass the catch-all route's handler, so a tool test exercises
  the actual API, authentication and audit without a server.
- **Distribution is from the repository** (`npm run mcp`, or `node packages/mcp/dist/server.js`)
  until there is a reason to publish to npm. The container image gains an entrypoint when the
  HTTP mode lands.
- **A tool is curated, so adding an API operation adds no tool by default.** The parity guard
  does not extend to MCP, on purpose: the curated list is a judgement, and the API remains the
  complete surface.
