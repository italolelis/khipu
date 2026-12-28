# The public API and the MCP server

Everything you can do in the app, a script or an agent can do over HTTP. The API
is the same Operations the app itself calls, so its Permissions, audit trail and
validation are the same ones.

## The API

- **Where:** `/api` on your instance's own address (`http://localhost:3000/api`).
- **The spec:** [`api/openapi.yaml`](../../api/openapi.yaml) is the contract and
  is written first. A running instance serves it at `/api/openapi.yaml` and a
  rendered reference at `/api/docs`, both public.
- **Wire format:** JSON, `snake_case`, following Zalando's API guidelines.
- **Authentication:** bearer tokens only. A **Personal Access Token** is minted in
  the app (Account, Tokens) with exactly the Permissions you choose; send it as
  `Authorization: Bearer khipu_pat_...`. With Auth0 configured, the API also accepts
  Auth0 access tokens for its audience. The native app signs in at
  `/oauth/authorize` and `/oauth/token`, outside this spec, and sends its App
  Session's own tokens
  ([ADR-0045](../adr/0045-a-native-app-holds-an-app-session.md)). A token is always its owner: an agent
  holding yours acts as you ([ADR-0011](../adr/0011-an-agent-holding-your-token-acts-as-you.md)),
  so grant as little as will do. Storing a bank's credentials and giving a bank permission
  (`POST /bank-consents`) take an App Session and no other token.
- **Writes:** every write takes `dry_run=true`, which runs it and rolls it back
  so the answer is exactly what the real call would give, and an `Idempotency-Key`
  header, which makes a retry safe.
- **Errors:** [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details,
  with a stable `type` URI per kind of failure. See [Problem types](problems.md).
- **Figures are known or withheld.** A figure the API cannot defend comes back
  withheld with the reason, never as a zero or a guess.

[ADR-0009](../adr/0009-the-public-api-and-the-service-layer.md) and
[ADR-0010](../adr/0010-api-authentication.md) are the reasoning.

## Wrapped

A reader's year in money, frozen the day they wrap it
([ADR-0042](../adr/0042-a-wrapped-year-is-frozen-when-the-reader-wraps-it.md);
[Wrapped](../concepts/wrapped.md) explains the feature).

| Call | Answers | Permission |
|---|---|---|
| `GET /wrapped/{year}` | `200` with the year's facts as they were computed when it was wrapped. Later imports, Rules and price changes never move them. | `khipu.wrapped.read` |
| `POST /wrapped/{year}` | `202` with a job. The job syncs every connected Source over the recent range and refreshes prices, when the token also holds `khipu.sources.write` and `khipu.portfolio.write`. It then computes the facts and stores them. Follow it at `GET /jobs/{id}`. | `khipu.wrapped.write` |

A year opens on the day after its Wrapped cutoff, set for the whole instance by
[`KHIPU_WRAPPED_CUTOFF`](environment.md#behaviour) (default `12-22`), and never closes.
2026 is the first year with a story. Three problem types say why there is no story:

- [`wrapped-not-open`](problems.md#wrapped-not-open) (`404`): the year has not
  reached its cutoff, or is before 2026. Both calls answer it.
- [`not-wrapped`](problems.md#not-wrapped) (`404`): the year is open and you have
  not wrapped it. `POST` wraps it.
- [`already-wrapped`](problems.md#already-wrapped) (`409`): a year is wrapped once.
  The second `POST` is refused and nothing is recomputed.

A figure the year cannot defend is withheld with its reason, as everywhere else in
the API. A Source whose last sync failed is named in `sync_failures` and does not
stop the wrap. The MCP tools are `get_wrapped` and `wrap_year`. The share image is
not in the API: it is drawn for the reader's own device share sheet, and every
value it can carry is already in `GET /wrapped/{year}`.

## The MCP server

`packages/mcp` lets an MCP client (Claude Desktop, Claude Code and others) read
your figures and, with the right Permissions, make careful changes. It is a thin
client of the API: it holds no data and imports no application code, so every tool
call is an API call made with your token.

Setup for stdio, for Claude Desktop and Claude Code, and for remote Streamable
HTTP, with the full tool list and the Permission each tool needs, is in
[`packages/mcp/README.md`](../../packages/mcp/README.md). The container image is
`ghcr.io/italolelis/khipu-mcp`. The design is
[ADR-0012](../adr/0012-the-mcp-server-is-a-thin-client-of-the-public-api.md).

Its environment variables are in the [environment reference](environment.md#the-mcp-server).
