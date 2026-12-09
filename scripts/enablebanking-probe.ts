#!/usr/bin/env tsx
/**
 * What does a bank actually send through Enable Banking? The Aggregator spike, #76.
 *
 *   npm run aggregator:probe -- keygen --out <dir>
 *   npm run aggregator:probe -- banks --app-id <id> --key <private.pem> --country FI
 *   npm run aggregator:probe -- run   --app-id <id> --key <private.pem> \
 *        --bank "Mock ASPSP" --country FI --redirect https://<a URL Khipu does not serve>/ \
 *        [--psu-type personal] [--valid-days <n>] [--from YYYY-MM-DD] [--psu-ip <your IP>] \
 *        [--out <dir>] [--keep-session]
 *
 * ONLY A PERSON RUNS THIS, AND IT IS THE ONLY THING IN THE REPOSITORY THAT TALKS TO
 * A REAL BANK. No test imports it; `test:unit` stays offline (ADR-0016).
 *
 * IT WRITES TO NO DATABASE. It imports nothing that reaches `@/db` or a Service: the
 * Enable Banking client and mapper are pure, and what it learns is printed. That is
 * why it is on `scripts/storage-tools.ts`: the import-graph guard allows an adapter
 * only Services, and this one deliberately calls the client directly, because going
 * through an Operation would mean a Connection, a stored key and an import, which
 * is the build this spike exists to inform (spec #73 § Slices, 1).
 *
 * RAW RESPONSES STAY IN A SCRATCH DIRECTORY, under `.tmp/` by default, which is
 * gitignored. They hold real account data: read them, never commit or paste them.
 * What it PRINTS is `structuralSummary`, which carries counts, field names and type
 * codes and no value (`summary.test.ts` holds it to that).
 *
 * THERE IS NO CALLBACK ROUTE. `--redirect` names any HTTPS URL whitelisted on the
 * application; the bank sends the browser there with `?code=…&state=…`, the page
 * fails to load, and the address bar is pasted back here. Pasting the whole URL
 * lets the script check `state`. Running it once with an `http://` redirect is how
 * the spike learns whether the vendor accepts one.
 */
import { connect } from "node:tls";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  createEnableBankingClient,
  ENABLE_BANKING_API,
  fetchTransport,
  selectPsuHeaders,
  type PsuHeaders,
  type Transport,
} from "@/lib/aggregators/enablebanking/client";
import { EnableBankingError } from "@/lib/aggregators/enablebanking/errors";
import { quirksFor } from "@/lib/aggregators/enablebanking/bank-quirks";
import { mapAccount, mapTransactions } from "@/lib/aggregators/enablebanking/map";
import { generateApplicationKey, rs256Signer } from "@/lib/aggregators/enablebanking/signing";
import { structuralSummary, type ProbeAccount } from "@/lib/aggregators/enablebanking/summary";

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: {
    "app-id": { type: "string" },
    key: { type: "string" },
    country: { type: "string" },
    bank: { type: "string" },
    redirect: { type: "string" },
    "psu-type": { type: "string", default: "personal" },
    "valid-days": { type: "string" },
    from: { type: "string" },
    "psu-ip": { type: "string" },
    out: { type: "string" },
    "keep-session": { type: "boolean", default: false },
  },
});

function need(name: keyof typeof args): string {
  const v = args[name];
  if (typeof v !== "string" || !v) throw new Error(`--${name} is required.`);
  return v;
}

/* --------------------------- the network probes -------------------------- */

/**
 * The TLS group the vendor's endpoint negotiates with THIS runtime. Groups are
 * never pinned (ADR-0016 § Post-quantum posture): the point is to see what the
 * defaults give. On Node 24.5+ with OpenSSL 3.5, `getEphemeralKeyInfo()` reports a
 * hybrid group as `{ type: "TLSGroup", name: "X25519MLKEM768" }` (checked locally).
 */
function measureTls(): Promise<{ protocol: string | null; group: string | null } | null> {
  const host = new URL(ENABLE_BANKING_API).hostname;
  return new Promise((done) => {
    const socket = connect({ host, port: 443, servername: host }, () => {
      const info = socket.getEphemeralKeyInfo() as { name?: string } | null;
      done({ protocol: socket.getProtocol(), group: info?.name ?? null });
      socket.end();
    });
    socket.setTimeout(15_000, () => { socket.destroy(); done(null); });
    socket.on("error", () => done(null));
  });
}

/** A transport that also writes every raw body to `dir`, numbered in order. Values stay on disk. */
function recording(dir: string): Transport {
  let n = 0;
  return async (req) => {
    const res = await fetchTransport(req);
    const slug = new URL(req.url).pathname.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
    const file = join(dir, `${String(++n).padStart(3, "0")}-${req.method}-${slug}-${res.status}.json`);
    writeFileSync(file, res.body, { mode: 0o600 });
    return res;
  };
}

/* -------------------------------- commands ------------------------------- */

function keygen() {
  const dir = resolve(need("out"));
  mkdirSync(dir, { recursive: true });
  const { privateKeyPem, publicKeyPem } = generateApplicationKey();
  writeFileSync(join(dir, "private.pem"), privateKeyPem, { mode: 0o600 });
  chmodSync(join(dir, "private.pem"), 0o600);
  writeFileSync(join(dir, "public.pem"), publicKeyPem);
  console.log(`RSA-3072 key pair written to ${dir}.`);
  console.log("Upload public.pem to a new application in the Enable Banking Control Panel; keep private.pem out of the repository.");
}

function makeClient(transport?: Transport) {
  return createEnableBankingClient({
    signer: rs256Signer(readFileSync(need("key"), "utf8")),
    applicationId: need("app-id"),
    transport,
  });
}

async function banks() {
  const list = await makeClient().aspsps({ country: need("country") });
  for (const b of list.sort((a, z) => a.name.localeCompare(z.name))) {
    const days = Math.round(b.maximum_consent_validity / 86_400);
    const psu = b.required_psu_headers?.length ? ` · PSU headers: ${b.required_psu_headers.join(", ")}` : "";
    console.log(`${b.name}${b.beta ? " (beta)" : ""} · ${days} days${psu}`);
  }
  console.log(`\n${list.length} banks.`);
}

/** The code from what was pasted: a whole redirect URL (state checked), or the bare code. */
function codeFrom(pasted: string, state: string): string {
  const s = pasted.trim();
  if (!/^https?:\/\//i.test(s)) return s;
  const q = new URL(s).searchParams;
  const error = q.get("error");
  if (error) throw new Error(`The bank returned an error instead of a code: ${error}.`);
  if (q.get("state") !== state) throw new Error("The pasted URL's state does not match this run's; refusing it.");
  const code = q.get("code");
  if (!code) throw new Error("The pasted URL carries no code.");
  return code;
}

async function run() {
  const country = need("country");
  const bankName = need("bank");
  const redirect = need("redirect");
  const psuType = args["psu-type"] === "business" ? "business" : "personal";
  /* THE BANK'S MAXIMUM BY DEFAULT, because that is what Khipu asks for
     (`bank-connections.ts`). Spike #76: bunq answered a 1-day request with
     `error=invalid_request` and a 180-day one with a code. One sample, but a
     probe that asks differently from the app measures something else. */
  const validDays = args["valid-days"] === undefined ? Infinity : Number(args["valid-days"]);
  if (!(validDays > 0)) throw new Error("--valid-days must be a positive number.");

  const out = resolve(args.out ?? join(".tmp", "enablebanking-probe", new Date().toISOString().replace(/[:.]/g, "-")));
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const eb = makeClient(recording(out));

  const tls = await measureTls();
  console.log(tls ? `TLS: ${tls.protocol}, group ${tls.group}` : "TLS: not measured");
  console.log(`Redirect scheme: ${new URL(redirect).protocol.replace(":", "")}`);

  const bank = (await eb.aspsps({ country })).find((b) => b.name === bankName);
  if (!bank) throw new Error(`No bank named "${bankName}" in ${country}. Try the banks command.`);
  const maxDays = Math.floor(bank.maximum_consent_validity / 86_400);
  const days = Math.min(validDays, maxDays);
  console.log(`${bank.name}: beta ${bank.beta}, consent up to ${maxDays} days, asking for ${days}.`);
  console.log(`Required PSU headers: ${bank.required_psu_headers?.join(", ") || "none listed"}`);

  /* The person running this IS the reader, present, so PSU headers are honest
     here. Psu-Ip-Address can only come from them (--psu-ip). */
  const offered: PsuHeaders = { "Psu-User-Agent": "khipu-aggregator-probe" };
  if (args["psu-ip"]) offered["Psu-Ip-Address"] = args["psu-ip"];
  const psu = selectPsuHeaders(bank.required_psu_headers, offered);
  console.log(psu.ok
    ? "Sending PSU headers: yes (a reader-present fetch)."
    : `Sending PSU headers: no; missing ${psu.missing.join(", ")}, so this is a background fetch.`);
  const headers = psu.ok ? psu.headers : undefined;

  const state = randomUUID();
  const validUntil = new Date(Date.now() + days * 86_400_000).toISOString();
  const started = await eb.startAuthorization({
    access: { valid_until: validUntil },
    aspsp: { name: bank.name, country: bank.country },
    state,
    redirect_url: redirect,
    psu_type: psuType,
  });
  console.log(`\nThe vendor accepted the redirect URL. Open this, authorise at the bank, then paste the address bar:\n\n  ${started.url}\n`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pasted = await rl.question("Redirect URL (or the code): ");
  rl.close();
  const session = await eb.authorizeSession(codeFrom(pasted, state));
  writeFileSync(join(out, "session-id.txt"), session.session_id, { mode: 0o600 });

  const accounts: ProbeAccount[] = [];
  for (const resource of session.accounts) {
    if (!resource.uid) {
      console.log(`An account came back with no uid (blocked or closed at the bank); skipped.`);
      continue;
    }
    const balances = await eb.balances(resource.uid, headers);
    const walk = await eb.transactions(resource.uid, { strategy: "longest", dateFrom: args.from }, headers);
    const { key, balance } = mapAccount(resource, balances, quirksFor({ name: bank.name, country: bank.country }));
    accounts.push({ resource, balances, key, balance, walk, mapped: mapTransactions(key.externalId, walk.transactions) });
  }

  console.log(`\n${structuralSummary({ bank: { name: bank.name, country: bank.country }, accountsReturned: session.accounts.length, tls, accounts })}`);
  if (!session.accounts.length) {
    console.log("\nNo accounts: in restricted mode only accounts linked in the Control Panel are returned. Link them there.");
  }

  if (!args["keep-session"]) {
    await eb.deleteSession(session.session_id);
    console.log("\nSession ended at the vendor (pass --keep-session to keep it).");
  }
  console.log(`Raw responses: ${out}. They hold real account data: read them, never commit or paste them.`);
}

async function main() {
  const [command] = positionals;
  if (command === "keygen") return keygen();
  if (command === "banks") return banks();
  if (command === "run") return run();
  console.error("Usage: aggregator:probe -- keygen | banks | run   (see the header of scripts/enablebanking-probe.ts)");
  process.exitCode = 2;
}

main().catch((e: unknown) => {
  if (e instanceof EnableBankingError) {
    /* The code and its kind are what the spike needs; `redirect` here answers
       whether the vendor accepts a non-HTTPS or LAN redirect. */
    console.error(`Enable Banking refused: ${e.code ?? "no code"} (kind: ${e.kind}, HTTP ${e.status}). ${e.message}`);
  } else {
    console.error(e instanceof Error ? e.message : e);
  }
  process.exitCode = 1;
});
