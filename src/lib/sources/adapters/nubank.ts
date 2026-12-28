import { num, date as toDate } from "../csv";
import type { FetchResult, RawAccount, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   Nubank (BR) — conta statement, OFX preferred, CSV accepted.

   VERIFIED against a monthly export.

   THERE IS NO API, AND THAT IS NOT AN OVERSIGHT. Nubank has never published
   one for personal accounts. Open Finance Brasil exists and Nubank is a data
   holder in it, but consuming it requires BCB authorisation and ICP-Brasil
   certificates issued against a CNPJ — there is no path for an individual, and
   the aggregators that resell it are exactly the intermediary this project
   does not use. The unofficial clients are all dead: pynubank has carried a
   discontinuation notice since Nubank began requiring facial verification in
   August 2023, and every Node port died in the same window. Files it is.

   BOTH FORMATS ARE ACCEPTED BUT OFX IS BETTER, and the difference is not
   stylistic. The CSV has four columns — Data, Valor, Identificador, Descrição
   — and no currency, no balance and no account number. The OFX carries all
   three: CURDEF says BRL, LEDGERBAL gives the closing balance with its own
   as-of date, and BANKACCTFROM identifies the account. A Brazilian account
   imported from CSV would default to the app's base currency and be silently
   wrong by the whole exchange rate.

   THE IDEMPOTENCY KEY IS REAL, for once. Both formats carry the same
   server-side UUID — `Identificador` in the CSV, `FITID` in the OFX — so
   re-importing an overlapping month is safe without the reconstruction the
   ING adapter needs. The UUIDs are time-ordered: the first eight hex digits
   are a Unix timestamp, which is a useful sanity check but is NOT used as one,
   because an id format is the bank's business and may change.

   The card invoice (fatura) is a SEPARATE export and is not handled here. Its
   CSV has no identifier column at all, so only its OFX is safely importable —
   see the note at the bottom of this file before adding it.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   THE TWO FORMATS MUST LAND ON THE SAME ACCOUNT, and this is the only thing
   that makes that true.

   The OFX names the account `11122233-4`; the CSV does not name it at all.
   The first cut fell back to the literal string "conta", which meant importing
   both files from one export produced TWO accounts holding the SAME three
   transactions — uniqueness is per (account, external id), so the identical
   FITIDs did not collide, they just landed twice. Every total would have
   doubled, and both accounts would have looked entirely plausible.

   The filename carries the number: `NU_11122233_01JUN2026_30JUN2026.csv`,
   which is the OFX's ACCTID with its check digit rejoined. Reducing both to
   digits makes them the same key.
--------------------------------------------------------------------------- */
const acctKey = (raw: string) => raw.replace(/\D/g, "") || raw.trim();

/** `NU_11122233_01JUN2026_30JUN2026.csv` → `11122233`. */
function acctFromFileName(fileName: string): string | null {
  const m = /^NU_(\d{4,})_/i.exec(fileName);
  return m ? m[1]! : null;
}

/** `20260605000000[-3:BRT]` → `2026-06-05`. The zone is noise for a date. */
function ofxDate(raw: string | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec((raw ?? "").trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * Read one SGML tag's value.
 *
 * OFX 1.0.2 is SGML, not XML: a closing tag is optional and real files from
 * other issuers omit them freely. This export happens to close everything,
 * which is exactly why the parser must not depend on it — the day a fatura or
 * a re-branded export arrives with bare tags, an XML parser fails on the whole
 * file rather than one field. So: take everything up to the next tag or line
 * end, and strip a closing tag if one happens to be there.
 */
function tag(block: string, name: string): string | undefined {
  const m = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(block);
  return m?.[1]?.trim() || undefined;
}

/**
 * The text between an opening tag and the FIRST closing tag after it, or undefined when
 * none follows, from `from` on; `end` says where to resume.
 *
 * THIS REPLACES `/<X>([\s\S]*?)<\/X>/gi`, which is quadratic on a file of opening tags with
 * no closing one: each opener's lazy scan runs to the end of the text before failing, and a
 * 10 MB upload holds a million of them. The two are equivalent, and the reason is the
 * stop: if no closing tag follows THIS opener, none follows any later one, so the first
 * miss ends the scan. Each search below starts where the last stopped, so the whole file is
 * read once. The tags are found with a case-insensitive regex rather than on a lowercased
 * copy, because lowercasing can change a string's length and the offsets would drift.
 */
function* blocks(text: string, name: string): Generator<string> {
  const open = new RegExp(`<${name}>`, "gi");
  const close = new RegExp(`</${name}>`, "gi");
  let from = 0;
  for (;;) {
    open.lastIndex = from;
    const opened = open.exec(text);
    if (!opened) return;
    const start = opened.index + opened[0].length;
    close.lastIndex = start;
    const closed = close.exec(text);
    if (!closed) return;
    yield text.slice(start, closed.index);
    from = closed.index + closed[0].length;
  }
}

/** The first block of that name, or "" (a file may have none). */
const firstBlock = (text: string, name: string): string => blocks(text, name).next().value ?? "";

function parseOfx(text: string, fileName: string): FetchResult {
  const warnings: string[] = [];

  // A credit-card export is a different shape and a different sign convention.
  // Importing it as a bank statement would invert every purchase.
  if (/<CREDITCARDMSGSRSV1>|<CCSTMTRS>/i.test(text)) {
    return {
      accounts: [], transactions: [], holdings: [],
      warnings: [
        `${fileName} is a credit-card invoice (fatura), not a conta statement. Card imports ` +
        `are not supported yet — the amounts carry the opposite sign and would read as income.`,
      ],
    };
  }

  const acct = firstBlock(text, "BANKACCTFROM");
  const externalId = acctKey(tag(acct, "ACCTID") ?? "conta");
  const currency = tag(text, "CURDEF") ?? "BRL";

  const balRaw = firstBlock(text, "LEDGERBAL");
  const balance = balRaw ? Number(tag(balRaw, "BALAMT")) : undefined;

  const transactions: RawTransaction[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let collisions = 0;

  for (const block of blocks(text, "STMTTRN")) {
    const date = ofxDate(tag(block, "DTPOSTED"));
    const amount = Number(tag(block, "TRNAMT"));
    const id = tag(block, "FITID");

    if (!date || !Number.isFinite(amount) || !id) { skipped++; continue; }

    /* Zero-amount rows exist in real exports — "saldo restante da fatura
       anterior" and similar bookkeeping lines. They are not transactions and
       would show up as a stream of €0 entries nobody can categorise. */
    if (Math.round(amount * 100) === 0) continue;

    if (seen.has(id)) { collisions++; continue; }
    seen.add(id);

    const memo = tag(block, "MEMO") ?? "Nubank transaction";
    transactions.push({
      externalId: `nubank-${id}`,
      accountExternalId: externalId,
      date,
      amount,
      currency,
      description: memo,
      counterparty: counterpartyFrom(memo),
    });
  }

  if (skipped) warnings.push(`${skipped} entries were missing a date, amount or id and were left out.`);
  if (collisions) {
    warnings.push(
      `${collisions} entries repeated an id already seen in this file and were treated as ` +
      `duplicates. If that looks wrong, say so — it would mean FITID is not unique here.`,
    );
  }

  const account: RawAccount = {
    externalId,
    name: "Nubank",
    kind: "checking",
    currency,
    balance: Number.isFinite(balance) ? balance : undefined,
  };

  // Oldest first, so any downstream running total is built in the order it
  // actually happened.
  transactions.sort((a, b) => a.date.localeCompare(b.date));
  return { accounts: [account], transactions, holdings: [], warnings };
}

/**
 * The counterparty, pulled out of Nubank's structured memo.
 *
 * Memos follow "<what happened> - <who> - <document> - <bank> ..." and the
 * second segment is the name. Worth extracting because a categorisation rule
 * is written against a merchant, and matching on the whole memo would mean
 * matching on an agency and account number that differ every time.
 *
 * Returns null rather than guessing when the shape does not hold — a wrong
 * counterparty is worse than none, because rules get written against it.
 */
function counterpartyFrom(memo: string): string | null {
  const parts = memo.split(" - ").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const who = parts[1]!;
  // A document number or an account line is not a name.
  if (/^\d[\d.\-/•]*$/.test(who)) return null;
  return who;
}

function parseCsv(text: string, fileName: string): FetchResult {
  // A byte-order mark would otherwise become part of the first header name and
  // the date column would silently not be found.
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const header = (lines.shift() ?? "").split(",").map((h) => h.trim().toLowerCase());

  const iDate = header.indexOf("data");
  const iAmount = header.indexOf("valor");
  const iId = header.indexOf("identificador");
  const iDesc = header.indexOf("descrição");

  if (iDate === -1 || iAmount === -1 || iId === -1) {
    return {
      accounts: [], transactions: [], holdings: [],
      warnings: [
        `${fileName}: expected the columns Data, Valor and Identificador. This does not look ` +
        `like a Nubank conta export.`,
      ],
    };
  }

  const warnings = [
    /* Said every time, because it is a real limitation and not an edge case:
       the CSV carries no currency and no balance, so a Brazilian account
       imported this way would be read in the app's base currency and be wrong
       by the entire exchange rate. */
    "The CSV carries no currency or balance, so this import assumes BRL. The OFX from the " +
    "same export has both — prefer it.",
  ];

  const fromName = acctFromFileName(fileName);
  const externalId = fromName ?? "conta";
  if (!fromName) {
    warnings.push(
      "The file has been renamed, so the account number could not be read from it. These rows " +
      "will land in a separate account from any OFX import of the same statement — rename it " +
      "back to the NU_<number>_... form, or import the OFX instead.",
    );
  }

  const transactions: RawTransaction[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const line of lines) {
    const c = splitCsvLine(line);
    const date = toDate(c[iDate]);
    const amount = num(c[iAmount]);
    const id = (c[iId] ?? "").trim();
    if (!date || amount === undefined || !id || seen.has(id)) { skipped++; continue; }
    seen.add(id);

    const memo = (iDesc === -1 ? "" : c[iDesc] ?? "") || "Nubank transaction";
    transactions.push({
      externalId: `nubank-${id}`,
      accountExternalId: externalId,
      date,
      amount,
      currency: "BRL",
      description: memo,
      counterparty: counterpartyFrom(memo),
    });
  }

  if (skipped) warnings.push(`${skipped} rows could not be read and were left out.`);
  transactions.sort((a, b) => a.date.localeCompare(b.date));

  return {
    accounts: [{ externalId, name: "Nubank", kind: "checking", currency: "BRL" }],
    transactions, holdings: [], warnings,
  };
}

/** Descriptions contain commas and are quoted when they do. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (ch === "," && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

export const nubankAdapter: SourceAdapter = {
  id: "nubank",
  name: "Nubank (BR)",
  kind: "csv",
  country: "BR",
  formats: ["csv", "ofx"],
  category: "bank",
  description:
    "Conta statement exported from the app. The OFX carries the currency, the closing balance " +
    "and a stable transaction id, so re-importing an overlapping month is safe.",
  setupHint:
    "In the app: your account → swipe left through the action buttons → Exportar extrato → " +
    "pick the month. Nubank emails you PDF, OFX and CSV together — upload the OFX. " +
    "There is no web login for personal accounts and no API, official or otherwise.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: false, incremental: false,
  },

  detect(fileName, head) {
    if (/nu_\d+.*\.(ofx|csv)$/i.test(fileName)) return true;
    if (/NU PAGAMENTOS|nubank/i.test(head)) return true;
    // The conta CSV's header is distinctive enough on its own.
    return /^data,valor,identificador/i.test(head.trim());
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    /* The conta export is UTF-8 and says so in its header. The fatura is
       CHARSET:1252 in the wild, so the encoding is read from the file rather
       than assumed — decoding a Latin-1 file as UTF-8 does not throw, it just
       turns every accented merchant name into replacement characters and then
       the rule someone wrote against the correct spelling stops matching. */
    const ascii = content.toString("latin1");
    const declared = /ENCODING:\s*([A-Z0-9-]+)/i.exec(ascii)?.[1]?.toUpperCase();
    const charset = /CHARSET:\s*([A-Z0-9-]+)/i.exec(ascii)?.[1]?.toUpperCase();
    const latin = declared === "USASCII" && charset === "1252";
    const text = latin ? ascii : content.toString("utf8");

    return /<OFX>/i.test(text) ? parseOfx(text, fileName) : parseCsv(text, fileName);
  },
};

/* ---------------------------------------------------------------------------
   BEFORE ADDING THE CARD INVOICE (fatura), read this.

   1. Its CSV has NO identifier — the columns are date, category, title,
      amount, and have been for eight years. Two identical charges on one day
      are indistinguishable, so it cannot be re-imported idempotently. Only the
      fatura OFX, which has FITID, is safe.
   2. The signs are inverted between its two formats: a purchase is positive in
      the CSV and negative in the OFX.
   3. UNVERIFIED AND IMPORTANT: instalment rows carry a FITID whose time prefix
      is the ORIGINAL PURCHASE date, not the invoice month. If the same FITID
      recurs across consecutive invoices for instalments 2..N of one purchase,
      a FITID-keyed import would silently drop all but the first. Check two
      consecutive invoices from one card before choosing the key; if it repeats,
      the key must include the memo, which carries "Parcela N/M".
--------------------------------------------------------------------------- */
