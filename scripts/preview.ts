/* ---------------------------------------------------------------------------
   npm run preview — a production build of the app, on real data, that does not
   write to it by itself.

   Builds, then serves on PORT (default 3200) under `PREVIEW_ENV`: no Auth0, no
   automatic price or bank pulls. It reads `KHIPU_DB` like everything else, so
   point that at a `VACUUM INTO` copy when the change being looked at writes.
   Pressing Sync or saving a form in the browser still writes — the flags stop
   the app from doing it unasked, not the reader.

     npm run preview                 build and serve on :3200
     npm run preview -- --no-build   serve the build already in .next
     PORT=3300 npm run preview       another port, for a second worktree

   Why not `npm start`: it serves with the Auth0 variables from `.env.local`,
   so a page asks for a login, and it lets every page load start a price sync.
--------------------------------------------------------------------------- */
import { spawn, spawnSync } from "node:child_process";
import { PREVIEW_ENV } from "./preview-env";

const port = process.env.PORT ?? "3200";
const env = { ...process.env, ...PREVIEW_ENV };

if (!process.argv.includes("--no-build")) {
  const build = spawnSync("npm", ["run", "build"], { stdio: "inherit", env });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const database = process.env.DATABASE_ADAPTER === "postgres"
  ? "Postgres, from DATABASE_*"
  : process.env.KHIPU_DB ?? "./data/khipu.db, the REAL one";
console.log(`\npreview: http://localhost:${port} · ${database}\n`);
const server = spawn("npx", ["next", "start", "-p", port], { stdio: "inherit", env });
server.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.kill(signal));
}
