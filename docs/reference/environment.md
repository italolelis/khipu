# Environment variables

Khipu is configured in two places. **Most of it is in the app**, under Settings:
bank and broker connections (verified, encrypted at rest, never written to a
file), your profile, your categories and rules. **This page is the machine-level
rest**: which database, where the key lives, how people sign in.

Every variable is optional unless a row says otherwise, and a default install runs
with none of them. The source of truth is [`.env.example`](../../.env.example)
(read its comments for the reasoning) and the resolvers it points at,
`src/db/config.ts` and `src/lib/auth/config.ts`. A contradiction between two
variables is a startup error that names them, not a silent precedence rule.

For secrets, prefer the `*_FILE` form where one exists: the value stays out of the
process environment and `docker inspect`, and it is the form Docker, Swarm and
Kubernetes secrets arrive in. A file wins over the plain variable, its contents are
trimmed, and an unreadable or empty file fails the startup.

## Database

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_ADAPTER` | `sqlite` | `sqlite` or `postgres`. The published image supports only `postgres`, so it must be set there. |
| `KHIPU_DB` | `./data/khipu.db` | The SQLite file. Ignored under Postgres. |
| `DATABASE_DSN` | unset | A Postgres connection string, passed to the driver as written. **Or** the decomposed form below; setting both is a startup error. |
| `DATABASE_HOST` | unset | Postgres host. Required with the decomposed form. |
| `DATABASE_PORT` | `5432` | Postgres port. |
| `DATABASE_NAME` | unset | Database name. Required with the decomposed form. |
| `DATABASE_USERNAME` | unset | Role name. Required with the decomposed form. |
| `DATABASE_PASSWORD` | unset | The password. Prefer the file form. |
| `DATABASE_PASSWORD_FILE` | unset | A path to a file holding the password. Wins over `DATABASE_PASSWORD`; a path that cannot be read fails the startup. |

## Encryption

| Variable | Default | Meaning |
|---|---|---|
| `KHIPU_KEY` | unset | 64 hex characters (32 bytes), the master key for stored credentials. Wins over the keyfile. |
| `KHIPU_KEYFILE` | `./data/.keyfile` | Where the key lives when `KHIPU_KEY` is unset. Generated with mode 0600 on first use. |

What the key protects against, and what it does not: [Encryption](../self-hosting/encryption.md).

## Sign-in

No `AUTH0_*` and no `OIDC_*` variable set is **single-user mode**: no login page.
Configure exactly one provider; both is a startup error, and a partial OIDC block
or a partial Auth0 block (`AUTH0_CLIENT_ID` or `AUTH0_CLIENT_SECRET` set without all
three of `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`) names the missing
variables instead of falling back to single-user mode. See [OIDC](../self-hosting/oidc.md)
and [Auth0](../self-hosting/auth0.md).

| Variable | Meaning |
|---|---|
| `OIDC_ISSUER` | The provider's issuer URL, exactly as its discovery document states it. `https://` unless loopback. |
| `OIDC_CLIENT_ID` | The client registered for Khipu. |
| `APP_BASE_URL` | The address people use to reach Khipu, as your proxy presents it. `https://` unless loopback. Register `<APP_BASE_URL>/auth/callback` with the provider. |
| `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_SECRET_FILE` | The client secret, in plaintext. The file wins. |
| `OIDC_SESSION_SECRET` / `OIDC_SESSION_SECRET_FILE` | Encrypts Khipu's session cookie. At least 32 bytes, independent of the client secret: `openssl rand -base64 32`. |
| `OIDC_LOGOUT_URL` | Where to send a reader to sign out when the provider advertises no `end_session_endpoint` (Authelia). |
| `AUTH0_DOMAIN` | The Auth0 tenant's own domain (`<tenant>.eu.auth0.com`), never the custom one. |
| `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | The Auth0 web application. |
| `KHIPU_ALLOWED_HOSTS` | Single-user mode only. Extra hostnames this instance answers to, comma-separated (ports ignored), beside `localhost`, `127.0.0.1`, `::1` and the host of `APP_BASE_URL`. Any other `Host`, `X-Forwarded-Host` or `Origin` gets `421`. [Deploy](../self-hosting/deploy.md#sign-in). |
| `KHIPU_OWNER_EMAIL`, `KHIPU_OWNER_SUB` | Auth0 only. Who may claim the one unclaimed single-user database on the first sign-in: a verified email, or a provider subject. Neither set means nobody claims it. [Deploy](../self-hosting/deploy.md#sign-in). |
| `AUTH0_CUSTOM_DOMAIN` | The tenant's custom domain, where people sign in. Passkeys need it. |
| `AUTH0_API_AUDIENCE` | The audience for the public API. With it, the API accepts Auth0 access tokens as well as Personal Access Tokens. |
| `AUTH0_M2M_CLIENT_ID`, `AUTH0_M2M_CLIENT_SECRET` | The machine client the Account page uses, with its two read/update scopes. |

The remaining `AUTH0_*` variables (`AUTH0_MGMT_TOKEN`, `AUTH0_WEB_CLIENT_IDS`,
`AUTH0_RELYING_PARTY_ID`, `AUTH0_DB_CONNECTION`, `AUTH0_SETUP_*`, `AUTH0_GOOGLE_CONNECTION`)
belong to the `npm run auth0:*` scripts that configure a tenant; they are described
in [Auth0](../self-hosting/auth0.md), and `RESEND_API_KEY` is read by the same script
to set up a mail sender.

## Behaviour

| Variable | Default | Meaning |
|---|---|---|
| `OWN_IBANS` | unset | Comma-separated IBANs you hold at institutions Khipu does not import. Payments to them count as transfers between your own accounts, not spending, so the same euro is not counted twice. |
| `KHIPU_WRAPPED_CUTOFF` | `12-22` | The Wrapped cutoff, as `MM-DD`: the last day of the year a Wrapped story covers, the same for every reader on the instance. A year opens the day after it. An invalid value, or `02-29`, stops start-up and names the variable. |
| `KHIPU_NO_AUTO_PRICES` | unset | `1` stops the automatic price refresh, both the one a page load can trigger and the one Khipu runs on its own every half hour. Either fetches only when a newer close can exist, at most every four hours. `npm run preview` sets it. |
| `PORT`, `HOSTNAME` | `3000`, `0.0.0.0` (image) | The listening port and interface of the app image. |

## The MCP server

Separate from the app; see [the API reference](api.md#the-mcp-server).

| Variable | Default | Meaning |
|---|---|---|
| `KHIPU_URL` | none, required | The app's address, without a trailing `/api`. |
| `KHIPU_TOKEN` | none, required for stdio | A Personal Access Token. In HTTP mode each client sends its own as a bearer token. |
| `KHIPU_MCP_TRANSPORT` | `stdio` | `http` serves the protocol over HTTP instead (same as `--http`). |
| `KHIPU_MCP_HOST`, `KHIPU_MCP_PORT` | `127.0.0.1`, `3333` | Where HTTP mode listens. The container image listens on `0.0.0.0`. |
| `KHIPU_MCP_ALLOWED_HOSTS` | localhost names | Comma-separated `Host` values the server accepts. |
| `KHIPU_MCP_ALLOWED_ORIGINS` | any localhost origin | Comma-separated exact origins, for a browser client. |

## Development only

`KHIPU_TEST_POSTGRES` (arms `npm run test:pg`; see `.env.example` for why it must
be named twice to point at anything but the test database) and `KHIPU_SCHEMA_VERSION`
(set by the build) are not for deployments. `BUNQ_API_KEY` and `BUNQ_API_BASE` are read
only by command-line scripts; connect bunq in Settings instead.
