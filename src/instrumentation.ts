/* Validate sign-in configuration before serving requests rather than leaving a
   half-configured deployment to fail only when its first reader signs in. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { resolveAuthConfig } = await import("./lib/auth/config");
    resolveAuthConfig();
  }
}
