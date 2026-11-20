/**
 * The container healthcheck, in Node, because the image has no shell.
 *
 * WHY THIS FILE EXISTS AT ALL. `HEALTHCHECK CMD-SHELL "curl -f ..."` is how
 * healthchecks are usually written, and none of those can work
 * against a distroless image: there is no `sh` to interpret the string and no
 * `curl` to invoke. The failure is not a subtle one — the probe reports
 * unhealthy always, which looks exactly like an application that will not
 * start, so the first thing it costs is an afternoon.
 *
 * Node is the one interpreter the image is guaranteed to have, since it is the
 * runtime. So the probe is a Node script:
 *
 *   healthcheck:
 *     test: ["CMD", "/nodejs/bin/node", "healthcheck.mjs"]
 *
 * IT PROBES `/ready`, NOT `/live`, and that is a deliberate reading of what
 * Swarm does with the answer. Swarm has no separate readiness concept: an
 * unhealthy task is pulled out of the routing mesh AND eventually restarted.
 * Restarting is the wrong response to a skipped migration job, but being held
 * out of the mesh is exactly right, and serving traffic against last release's
 * schema is worse than a restart loop that is visibly failing for a stated
 * reason. `/live` is here for an orchestrator that distinguishes the two —
 * Kubernetes, if this ever moves — and `docs/self-hosting/deploy.md` says which to wire
 * where.
 *
 * EXIT 0 OR 1, AND NOTHING ELSE. Docker reads the exit code only; the body is
 * printed into `docker inspect`'s health log, which is the one place an
 * operator gets the reason without a shell. So the body is echoed to stdout on
 * failure and swallowed on success.
 */

const port = process.env.PORT ?? "3000";

/* HARDCODED, AND IT WAS BRIEFLY AN ENVIRONMENT VARIABLE. An override looked
   harmless and undoes the paragraph above: pointing this at `/live` produces a
   healthcheck that passes while the schema is wrong, which is the exact failure
   `/ready` exists to catch, and it was documented nowhere. If a probe needs a
   different path, it can call the URL directly. */
const path = "/ready";

/* A HARD DEADLINE, BECAUSE A HANGING PROBE IS NOT A FAILING PROBE. Without
   this the request can outlive the healthcheck's own `timeout` and Docker kills
   the process with no output at all, which reports as unhealthy with an empty
   reason — the least useful of the available answers. Three seconds is well
   inside any sane `timeout:` and well outside the time `/ready` takes, which is
   one small query. */
const TIMEOUT_MS = 3_000;

/* 127.0.0.1 AND NOT `localhost`. The container may resolve `localhost` to ::1
   first, and the server binds whatever HOSTNAME says — 0.0.0.0 in the
   Dockerfile, which is IPv4. A probe that fails on address family looks
   identical to an application that is down. */
const url = `http://127.0.0.1:${port}${path}`;

try {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "user-agent": "khipu-healthcheck" },
  });

  if (response.ok) process.exit(0);

  /* The body is the whole value of this on failure: `/ready` names the applied
     version, the version the image expects, and which way round they are. */
  console.error(`${path} -> ${response.status}: ${(await response.text()).slice(0, 512)}`);
  process.exit(1);
} catch (err) {
  console.error(`${path} could not be probed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
