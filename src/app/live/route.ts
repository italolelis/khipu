/* ---------------------------------------------------------------------------
   Is this process wedged?

   IT DOES NOT TOUCH THE DATABASE, AND THAT IS THE ENTIRE DESIGN. A liveness
   probe decides whether the orchestrator KILLS the container, so wiring it to
   the database turns a Postgres outage into an endless restart loop: every
   replica is declared dead, restarted, finds the database still down and is
   declared dead again. Nothing is repaired by that, and something is lost —
   `src/lib/jobs.ts` runs a sync as a promise in a long-lived process, so each
   restart drops whatever import or price refresh was in flight.

   The database question is `/ready`, which decides whether to send TRAFFIC. A
   container that cannot serve is held out of the routing mesh and left running;
   a container that is wedged is killed. Those are different verdicts and they
   need different endpoints.

   SO THE ONLY THING THIS ASSERTS IS THAT THE EVENT LOOP STILL RUNS. Answering
   at all is the whole signal. There is deliberately no work here to get slow.
--------------------------------------------------------------------------- */

/** Never cached: a cached liveness probe answers for a process that may be gone. */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { status: "live" },
    { headers: { "cache-control": "no-store" } },
  );
}
