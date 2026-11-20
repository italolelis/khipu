import { Failure } from "@/components/chrome/failure";
import { Button } from "@/components/ui/button";

/* ---------------------------------------------------------------------------
   A URL that matches no route at all.

   SEPARATE FROM THE DASHBOARD'S because it cannot assume the shell. This one is
   reached by typing a wrong address or following a stale bookmark, which means
   the `(dashboard)` layout never ran — there is no rail and no app bar to sit
   inside, so it centres itself the way `app/error.tsx` does.

   The dashboard's version is the one `notFound()` reaches from a record page,
   and it says something different: there, the route was right and the row was
   not. Here the address itself is wrong. Two situations, two sentences —
   collapsing them into one file would mean one of the two lying.

   A PLAIN ANCHOR RATHER THAN `Link`: this renders outside the dashboard layout,
   so going home is a fresh load of the shell rather than a client navigation
   within one that is not mounted.
--------------------------------------------------------------------------- */

export default function NotFound() {
  return (
    <div className="flex min-h-dvh items-center justify-center px-5 py-16">
      <Failure
        kind="missing"
        title="There is no page at this address."
        actions={
          <Button size="sm" variant="outline" asChild><a href="/">Go to the overview</a></Button>
        }
      >
        <p>
          The link may be out of date, or the address mistyped. Nothing is wrong with your
          data — this is a routing miss, and no read was attempted.
        </p>
      </Failure>
    </div>
  );
}
