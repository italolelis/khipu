# The production image: a Node runtime, this application, and nothing else.
#
# WHAT THIS REPO BUILDS AND WHAT IT DOES NOT. This builds the app image. The
# stack that runs it — the migration job, the secrets, the reverse-proxy
# labels — belongs to whoever deploys it, because orchestration changes on a
# different schedule from the code and a production compose file in here would
# be a second source of truth for the deployed shape. `docs/self-hosting/deploy.md` is the contract between the
# two: what this image expects, what it refuses, and how it is probed.
#
# THE APP DOES NOT MIGRATE, AND THAT IS ADR-0004. Migrations run as a one-shot
# `replicated-job` using golang-migrate, from the deployment's own definition, against
# `migrations/postgres`. This image therefore ships NO applier and no database
# client binary — what it ships instead is `/ready`, which refuses to report
# itself ready when `schema_migrations` is not the version this build expects.
# A deploy that skips the job gets a container that never joins the routing
# mesh and says why, rather than one that quietly serves last release's schema.
#
# NO SHELL, NO PACKAGE MANAGER, AND TWO CONSEQUENCES WORTH KNOWING BEFORE YOU
# DEBUG IT:
#
#   1. `docker exec` into this gets you nothing. There is no `sh`. That is the
#      point — but it means diagnosis is `docker service logs`, `/ready` and
#      `/internal/db`, which is why those three say as much as they do.
#   2. A `CMD-SHELL` healthcheck CANNOT WORK, and a healthcheck
#      written that way is the usual mistake. There is no shell to run the
#      string and no `curl` to call. Use the exec form against the Node binary
#      that is already here:
#
#        healthcheck:
#          test: ["CMD", "/nodejs/bin/node", "healthcheck.mjs"]
#
#      `healthcheck.mjs` is copied in below for exactly this. A `CMD-SHELL`
#      probe here does not report unhealthy for a good reason — it reports
#      unhealthy always, which looks identical to a broken app.

# ---------------------------------------------------------------------------
# Build. Needs the dev dependencies, which is why the driver cannot simply be
# absent here — see `outputFileTracingExcludes` in next.config.ts.
# ---------------------------------------------------------------------------
# Node 26 is the Active LTS (nodejs/Release schedule.json: LTS from 2026-10-28), for
# OpenSSL 3.5 and hybrid X25519MLKEM768 TLS. TLS groups are never pinned: the runtime
# negotiates whatever the peer offers. Distroless publishes nodejs26 for Debian 13
# only (no `nodejs26-debian12`), so both stages are trixie; bumping one alone would
# build against one glibc and run on another.
FROM node:26-trixie-slim AS build

WORKDIR /app

# The lockfile first, so a source-only change does not reinstall the world.
COPY package.json package-lock.json ./

# `--ignore-scripts`, AND THE TWO ALTERNATIVES BOTH FAILED FOR THE SAME REASON.
# The build needs devDependencies (Next, TypeScript, Tailwind), so `--omit=dev`
# is out. Both `npm ci` and `npm ci --omit=optional` then die compiling
# `better-sqlite3`: its install script goes to node-gyp rather than using the
# `linux-arm64` prebuild that ships inside the package, and this base image has
# no python3, make or g++. The visible error is "Could not find any Python
# installation to use", twenty lines deep, naming nothing about why a Postgres
# image is building a SQLite driver.
#
# AND IT DOES NOT NEED TO BUILD ONE. `outputFileTracingExcludes` in
# next.config.ts keeps that driver out of the standalone output entirely, so
# its native binary is never loaded by anything this image runs — the package
# has to be RESOLVABLE during the build, not working. Adding a C toolchain to
# compile a module that is then deliberately deleted is the wrong trade.
#
# WHAT SKIPPING SCRIPTS COSTS HERE IS NOTHING, checked rather than assumed.
# Six packages in the lockfile declare an install script: `better-sqlite3`
# (excluded from the output, above), three copies of `esbuild` (dev-only, and
# reached by `tsx`/`drizzle-kit`, neither of which runs in this image) and two
# of `fsevents` (optional, macOS-only). `next build` invokes none of them.
# Revisit this line if a dependency with a meaningful postinstall is ever added.
RUN npm ci --ignore-scripts

COPY . .

# NODE_ENV is set by the `build` script itself and must not be set here.
# AGENTS.md: "Never set NODE_ENV manually. A stale `development` breaks
# `next build` with a baffling `useContext of null`."
#
# This is also where KHIPU_SCHEMA_VERSION is stamped into the bundle, by
# next.config.ts reading `migrations/postgres`. The migration files are needed
# at BUILD time for that reason and are not needed at runtime at all.
#
# THE PRUNE IS PART OF THE BUILD STEP AND NOT A SEPARATE LAYER, so there is no
# layer in which the native module exists to be recovered from. `@img` is
# `sharp`'s platform binaries: Next's image-optimisation dependency, which
# nothing in this app uses — no component imports `next/image`, and AGENTS.md
# already records it as "an OPTIONAL dependency of Next that this app never
# invokes". Next copies it into the standalone output by its own path rather
# than through the file tracer, so no `outputFileTracingExcludes` entry reaches
# it; both spellings were tried and the `.node` binary was still there. A shell
# exists in THIS stage, which is why the removal can happen at all.
#
# If a `next/image` ever appears in this app, this `rm` is what to delete.
#
# `better-sqlite3` IS REMOVED HERE TOO, because the proxy's trace ignores the
# exclude. `src/proxy.ts` checks a session against the reader's sign-out cutoff
# (ADR-0040), so it reaches `src/storage/index.ts` and, through its dynamic
# `import("./sqlite")`, the SQLite driver. `outputFileTracingExcludes` in
# next.config.ts applies to ROUTE traces only; the proxy's trace is written
# without it, and the driver came back into the standalone output with its
# native prebuilds. The build failed at the gate below, which is the gate doing
# its job. The removal is safe for the reason next.config.ts gives: the image
# runs Postgres, and the SQLite adapter refuses to load without its driver.
# Checked by starting the pruned standalone server on Postgres: `/live` answers
# and a proxied request reaches the Postgres adapter.
# An empty directory to seed `./data` in the runtime stage, created here because
# distroless has no shell to `mkdir` with. See the COPY that uses it.
RUN mkdir -p /app/.docker-empty

RUN npm run build \
  && rm -rf .next/standalone/node_modules/@img .next/standalone/node_modules/better-sqlite3 \
  && find .next/standalone -name '*.node' -print | tee /tmp/natives.txt \
  && [ ! -s /tmp/natives.txt ]

# ---------------------------------------------------------------------------
# Runtime. Distroless: a Node runtime, no shell, no package manager, no apt.
# ---------------------------------------------------------------------------
FROM gcr.io/distroless/nodejs26-debian13 AS runtime

WORKDIR /app

# `nonroot` is a real uid in this base image, not a shell user. Declared before
# the COPYs so the files land owned by the account that reads them — there is
# no `chown` available later.
USER nonroot

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Standalone output is a self-contained tree: `server.js`, the traced subset of
# node_modules, and the static assets. The three COPYs are the shape Next
# documents — `.next/static` and `public` are deliberately NOT inside
# `standalone` and are silently missing (a working app with no CSS) if you
# forget them.
COPY --from=build --chown=nonroot:nonroot /app/.next/standalone ./
COPY --from=build --chown=nonroot:nonroot /app/.next/static ./.next/static
COPY --from=build --chown=nonroot:nonroot /app/public ./public

# The probe, because a distroless image has no curl and no shell to run one.
COPY --from=build --chown=nonroot:nonroot /app/docker/healthcheck.mjs ./healthcheck.mjs

# A WRITABLE `./data`, OWNED BY THE USER THAT RUNS, AND IT IS NOT DECORATION.
#
# The credential KEYFILE lives here (`src/lib/crypto.ts` creates `./data/.keyfile`
# on first use unless KHIPU_KEY is set). bunq used to keep its session here too,
# as `./data/bunq-context.json`; that now lives sealed inside each connection's
# own secret in the database, and the file is no longer read or written. An
# `mkdir` of `./data` failed in production with `EACCES: permission denied,
# mkdir './data'`, because `/app` belongs to root and the process is `nonroot`:
# the app reported it exactly, there was simply nowhere to write.
#
# `mkdir` CANNOT BE A `RUN` HERE, since distroless has no shell. So the
# directory is created in the build stage and copied with its ownership — which
# turns out to be the better mechanism anyway: Docker seeds a fresh named volume
# from the image's directory INCLUDING its ownership, so mounting a volume over
# this path lands owned by `nonroot` with no init container and no `chown`
# sidecar. An empty `VOLUME`-less image directory would give a root-owned mount
# and the same EACCES one layer further on.
#
# AND IT MUST BE A VOLUME IN PRODUCTION, not merely writable. A container-local
# directory is discarded on restart, and a keyfile generated afresh cannot open
# any stored credential. `docs/self-hosting/deploy.md` says which volume and
# what to seed it with.
COPY --from=build --chown=nonroot:nonroot /app/.docker-empty ./data

EXPOSE 3000

# The exec form and an absolute path. The distroless entrypoint is already
# `/nodejs/bin/node`, so this is its argument.
CMD ["server.js"]
