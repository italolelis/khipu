/* Validate sign-in configuration before serving requests rather than leaving a
   half-configured deployment to fail only when its first reader signs in. The
   Wrapped cutoff is checked here for the same reason (#152): a typo must stop
   start-up and name the variable, not move every reader's year in silence. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { resolveAuthConfig } = await import("./lib/auth/config");
    resolveAuthConfig();
    const { wrappedCutoff } = await import("./lib/wrapped/cutoff");
    wrappedCutoff();
    /* THE CLOSES REFRESH ON A SCHEDULE (#215), off with the same switch as the
       page-load refresh. Never during a build, which also evaluates this file. */
    if (process.env.KHIPU_NO_AUTO_PRICES !== "1" && process.env.NEXT_PHASE !== "phase-production-build") {
      const { startPriceSchedule } = await import("./services/price-schedule");
      startPriceSchedule();
    }
  }
}
