# Deploying Khipu

What the published images expect from whatever runs them: Docker Compose, Swarm,
Kubernetes, Nomad or a systemd unit. This page is the contract. If you only want
it running, start with [`deploy/compose.yaml`](../../deploy/compose.yaml), which
is this contract written as a Compose file, and come back here when something
does not behave.

Most of what follows is a constraint rather than a convenience, and three of them
are silent when broken: the migration job, the healthcheck form and the single
replica. [ADR-0004](../adr/0004-postgres-is-production-and-sqlite-is-the-test-store.md)
is the reasoning; this is the operational summary.

---

## The images

CI publishes three images to GitHub's container registry, all from one commit and
tagged identically:

| Image | What it is |
|---|---|
| `ghcr.io/italolelis/khipu` | The application. Distroless: **no shell, no package manager, no database client, and no SQLite driver.** |
| `ghcr.io/italolelis/khipu-migrations` | [golang-migrate](https://github.com/golang-migrate/migrate) with this release's Postgres migration chain baked in at `/migrations`. A one-shot job. |
| `ghcr.io/italolelis/khipu-mcp` | The optional [MCP server](../reference/api.md#the-mcp-server), a thin client of the public API. |

```
ghcr.io/italolelis/khipu:main       # every push to main
ghcr.io/italolelis/khipu:main-513-4c24486   # one main build, once every check passed
ghcr.io/italolelis/khipu:v1.2.3     # a release tag, plus :1.2.3, :1.2 and :1
```

Both architectures, `linux/amd64` and `linux/arm64`, are built natively and
published as one manifest, so the same tag runs on a Raspberry Pi and on a
server. Pulling needs no credentials while the packages are public.

**The app and migrations images must carry the same tag.** The schema belongs to
the application that expects it. If they drift, `/ready` answers 503 naming both
schema versions, which is loud rather than silent.

**To follow main**, track the numbered tags, not `:main`. `main-<number>-<commit>` never
moves, a higher number is a newer build, and all three images carry it. The app's is
published last, so once it exists the other two do. Main can carry a migration no release
has shipped, so back the database up before each update.

To build it yourself instead: `docker build -t khipu .`

### What the app image refuses to do

**It does not migrate.** It reports whether somebody else did, through `/ready`.
Migrations are a separate job; see [Migrations](#migrations).

**It does not run on SQLite.** The driver is excluded from the image, so
`DATABASE_ADAPTER=sqlite` fails to load the adapter rather than quietly opening a
file inside a container that is about to be replaced. SQLite is the default for
local development and the unit-test store; a production install is Postgres.

---

## Configuration

Every variable and the rules between them are in
[`.env.example`](../../.env.example) and the [environment reference](../reference/environment.md).
The resolver is `src/db/config.ts`, and it reports a contradiction as a startup
error rather than a connection failure.

The short version for a deployment:

| Variable | Notes |
|---|---|
| `DATABASE_ADAPTER` | `postgres`. Defaults to `sqlite`, so it must be set. |
| `DATABASE_DSN` | One connection string. **Or** the decomposed form below, never both. |
| `DATABASE_HOST` `_PORT` `_NAME` `_USERNAME` | Used only when `DATABASE_DSN` is unset. Host, name and username are required. |
| `DATABASE_PASSWORD_FILE` | A path. Wins over `DATABASE_PASSWORD`. Use this. |
| `KHIPU_KEY` / `KHIPU_KEYFILE` | Credential encryption. Env-or-file, never merged. [Encryption](encryption.md). |
| `OIDC_*`, `AUTH0_*` | Sign-in. Leave all unset for single-user mode. [OIDC](oidc.md), [Auth0](auth0.md). |

**Setting both `DATABASE_DSN` and the decomposed form is a startup error on
purpose**, because a connection built half from each reaches a host that is
written down nowhere.

### Secrets arrive as files

**Any secret that has a `*_FILE` form should use it.** The file's contents are
trimmed, the file wins over the plain variable when both are set, and an
unreadable or empty file fails the startup rather than falling back to something
weaker. That is the shape every orchestrator hands out secrets in: a Docker or
Swarm secret mounts at `/run/secrets/<name>`, and a Kubernetes `Secret` mounted
as a volume is a file as well. So the same variables work unchanged on Compose,
Swarm and Kubernetes, and the value stays out of `docker inspect` and the
process environment.

### Sign-in

With no `AUTH0_*` and no `OIDC_*` variables Khipu runs in **single-user mode**:
no login page, and whoever reaches the port is the reader. That suits a laptop, a
home server on a trusted network, or an instance behind a proxy that already
authenticates. For anything reachable by others, configure
[OIDC](oidc.md) (Authelia, Keycloak, Authentik and similar) or [Auth0](auth0.md).
Configuring both is a startup error.

**Single-user mode answers only to names you expect.** With no login, the name the
browser used is the only check left, and a web page can point its own hostname at
`127.0.0.1` (DNS rebinding) to read a loopback Khipu as you. So in this mode a request
whose `Host` (or `X-Forwarded-Host`, or `Origin`) is not expected gets `421`, before
any page runs. Expected: `localhost`, `127.0.0.1`, `::1`, the host of `APP_BASE_URL`,
and every entry of `KHIPU_ALLOWED_HOSTS` (comma-separated hostnames, ports ignored).
Reaching Khipu by a LAN name or IP, or behind a proxy that keeps the public `Host`,
means listing that name, for example `KHIPU_ALLOWED_HOSTS=khipu.lan,192.168.1.20`; if
the proxy sets `X-Forwarded-Host` too, list both. `/live`, `/ready` and `/api` are not
checked (the native app's sign-in under `/oauth` is), and the modes with a login are not affected.

**Moving an existing single-user database to Auth0: name the owner first.** That
database holds one user with all of the data and no sign-in. Auth0 hands it to the
first sign-in that is the owner you name, and to nobody else:

| Variable | Matches |
|---|---|
| `KHIPU_OWNER_EMAIL` | the email of a sign-in the provider has **verified**, case-insensitively |
| `KHIPU_OWNER_SUB` | the provider subject exactly (`auth0\|...`, `google-oauth2\|...`); the sturdier of the two |

Either matching is enough. With neither set, **no first sign-in is handed the data**
(a sign-in that does not match gets a new, empty Khipu), and the server log says
`neither KHIPU_OWNER_EMAIL nor KHIPU_OWNER_SUB is set`. Set the variable before the
owner's first sign-in: the row is only ever handed over while it is the one row, so
once another sign-in has made a second user the data stays where it is. Open
registration (Auth0's database connection) is why: a verified address proves an
inbox, not whose finances these are. OIDC never claims it (ADR-0018).

---

## State on disk: `/app/data` must be a volume

**The app is almost stateless, and the exception is easy to miss.** Everything
lives in Postgres except what is under `/app/data`:

- the credential **encryption keyfile** (`.keyfile`, mode 0600), generated on the
  first run unless you provide `KHIPU_KEY`.

The **bunq** session (RSA keypair, installation token, device registration and
session token) is no longer a file here. It is kept per connection, sealed inside
that connection's encrypted credential in the database, and deleted with it. An
older release left a plaintext `bunq-context.json` in this directory; Khipu no
longer reads it, so delete it. Each bunq connection registers once more, on its
next sync.

```yaml
volumes:
  - khipu-data:/app/data
```

The image ships an empty `/app/data` owned by the `nonroot` user, and Docker
seeds a fresh named volume from the image directory including its owner, so no
init container or `chown` is needed. A container-local directory is discarded on
restart, and a keyfile generated afresh cannot open any stored credential.

The keyfile is a secret: it decrypts every stored connection. Move it the way you
would a credential, and remove any temporary copy afterwards. [Backups](backups.md) covers keeping them with the
database.

---

## Probes

Two endpoints, and **they are not interchangeable.**

| Path | Question | Touches the database |
|---|---|---|
| `/live` | Is this process wedged? Should it be killed? | **No** |
| `/ready` | Should this container be sent traffic? | Yes |

Neither needs a session: the proxy in front of the app exempts both, because a
probe that is redirected to a login page reports the health of the login page.

### `/live` must never be wired to the database

A liveness probe decides whether the container is **killed**. Point it at the
database and a Postgres outage becomes an endless restart loop, which repairs
nothing, because the database is what is down, and costs something, because
`src/lib/jobs.ts` runs syncs as promises in a long-lived process and every
restart drops whatever was in flight.

### `/ready` is the deploy check

It compares the version in `schema_migrations` against the version this image
was built from, and returns `200` only when they match and the database is not
dirty.

```
$ curl -s localhost:3000/ready            # healthy
{"status":"ready","schemaVersion":1,"expectedSchemaVersion":1}

$ curl -s localhost:3000/ready            # migration job did not run
{"status":"not-ready","schemaVersion":null,"expectedSchemaVersion":1,
 "reason":"schema_migrations holds no row, so nothing has ever been migrated
 here. This image expects version 1. Either this is a fresh database or the
 migration job did not run; run it before sending traffic."}
```

It returns **503, not 500**: the container is working as designed and saying so;
the environment around it is wrong. It refuses in **both** directions. A database
*ahead* of the image is a rollback that left the schema in place, and the fix is
to roll forward rather than to migrate, so it gets a different sentence.

The connection error is deliberately not in the body. The body carries two
integers and a sentence; the host, port, database and user go to the server log,
where an authenticated operator reads them.

### The healthcheck cannot be `CMD-SHELL`

**This is the trap that will cost an afternoon.** A healthcheck written
`test: ["CMD-SHELL", "curl -f ..."]` has no shell and no `curl` to run in this
image. Such a probe does not fail informatively; it fails *always*, which looks
identical to an application that will not start.

Node is the one interpreter the image is guaranteed to have, and
`healthcheck.mjs` is copied in for this:

```yaml
healthcheck:
  test: ["CMD", "/nodejs/bin/node", "healthcheck.mjs"]
  interval: 30s
  timeout: 5s
  retries: 3
  # The app has to bind a port and answer one query. Below this, a cold start
  # reports unhealthy and a deploy that was going to work is rolled back.
  start_period: 30s
```

It probes `/ready`, prints the reason on failure (which is where
`docker inspect`'s health log gets it), and exits 0 or 1 and nothing else. On
Kubernetes, which separates the two questions, use `httpGet` on `/live` for the
liveness probe and on `/ready` for readiness.

---

## Migrations

**golang-migrate applies the chain, as a one-shot job. The app image contains no
applier.**

```yaml
migrate:
  image: ghcr.io/italolelis/khipu-migrations:<same tag as the app>
  restart: "no"            # a job: run to completion, never restart on success
  command:
    - -path=/migrations
    - -database=postgres://user:password@host:5432/dbname?sslmode=disable
    - -verbose             # logs each migration as it is applied
    - up
```

[`deploy/compose.yaml`](../../deploy/compose.yaml) does this with the password
read from a file; on Kubernetes it is a `Job` or a Helm pre-upgrade hook, on
Swarm a `replicated-job`.

- **The chain is baked into the image**, at `/migrations`. Nothing is mounted and
  nothing is fetched, so the schema and the application that expects it ship as
  the pair CI tested. Copying the chain around by hand creates two sources of
  truth that drift silently; fetching it at run time puts a token and an egress
  rule on the node. Baking has neither problem.
- **Behaviour of the job**, measured against a real Postgres:

  | Case | Exit |
  |---|---|
  | Chain applied | `0`, one line per migration |
  | Re-run with nothing to do | `0`, so a job is safe to re-run |
  | Wrong password | `1` |
  | Unreachable host | `1` |
  | `-path` with no migrations | `1` |

- **The password does not appear in the output.** golang-migrate redacts the
  connection string, and the source is a local path, so the DSN is the only secret
  on any printable path.
- **A non-zero exit is a failed job.** golang-migrate marks the database `dirty` at
  the migration that failed, and `/ready` refuses while that flag is set.
- The image sets no default command (the base image's would print help and exit
  zero, which is a job that succeeds while doing nothing), so a job started
  without arguments should be obviously wrong rather than silently green.

**Make sure the job runs once and stops.** An orchestrator that restarts a
finished container forever (a Swarm `replicated` service where you meant
`replicated-job`, a Kubernetes `Deployment` where you meant a `Job`) makes an
idempotent chain look fine for a while. Confirm the mode landed.

### Applying the chain by hand

For a database you can reach from a checkout, without a Go toolchain:

```bash
npm run migrate:pg              # up to the top of the chain
npm run migrate:pg -- --status  # read the version, change nothing
```

This is the TypeScript applier over the same files, writing the same
`schema_migrations` table golang-migrate reads.

---

## Backups

Snapshot before any upgrade or risky change. [Backups](backups.md) has the
Postgres procedure (`pg_dump -Fc` from a container beside the app, restored into a
fresh database and checked with `npm run verify:snapshot`) and the SQLite one.

---

## One replica

**`replicas: 1` is a correctness constraint, not a capacity choice. Do not raise
it because the machine has spare cores.**

`src/lib/jobs.ts` depends on there being exactly one long-lived process: a sync
runs as a promise that outlives the response. Two replicas break that three ways:
both accept the same sync, the job table is read and written with no lock and
races, and a rolling update kills work in flight. Where your orchestrator has the
option, stop the old instance before starting the new one (Swarm
`update_config: order: stop-first`, Kubernetes `strategy: Recreate`).

---

## Reverse proxy and TLS

The app speaks plain HTTP on port 3000 and does not terminate TLS. Put a reverse
proxy in front of it (Caddy, nginx, Traefik, an ingress) and forward the usual
`Host` and `X-Forwarded-*` headers.

- **Use HTTPS whenever sign-in is configured.** The OIDC session cookie is
  `__Host-` prefixed and therefore `Secure`; a browser keeps it only over HTTPS,
  or on a loopback address it treats as secure.
- `OIDC_ISSUER` and `APP_BASE_URL` must be `https://` unless the host is
  loopback. `APP_BASE_URL` is the address people type, as the proxy presents it.
- **Let `/live` and `/ready` through unauthenticated**, and do not put an
  authentication wall in front of them: an orchestrator cannot log in.
- **Single-user mode has no login of its own.** If the proxy is what keeps
  strangers out, it must authenticate every other path, and Khipu must be told
  the name it is reached by: `KHIPU_ALLOWED_HOSTS` (see Sign-in above).

---

## Building a production install outside Docker

If you install rather than build an image, the flags matter:

```bash
npm ci --omit=dev --omit=optional
```

`--omit=dev` alone is not enough: `drizzle-orm` declares `better-sqlite3` as an
optional peer dependency, so npm drops it only when both routes are omitted. The
`Dockerfile` does not use these flags, because a build needs the dev dependencies;
it reaches the same end differently.

---

## Verifying a deployment

```bash
# The two probes.
curl -s localhost:3000/live
curl -s localhost:3000/ready

# Which adapter, and the schema version it actually sees.
curl -s localhost:3000/internal/db
# {"adapter":"postgres","schemaVersion":1,"dirty":false}

# There is no shell in the image, so this is the confirmation rather than a failure:
docker exec <container> /bin/sh -c 'echo hi'
# OCI runtime exec failed: "/bin/sh": no such file or directory
```

Diagnosis is the container log, `/ready` and `/internal/db`, which is why those
say as much as they do. The healthcheck's reason is in `docker inspect`.
