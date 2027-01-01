/* ---------------------------------------------------------------------------
   What a file input must admit for each Statement format. Its own module so the
   Import screen, a client component, can use it without the registry, which
   carries parsers. An accept list filters what the reader can even choose, so it
   is built from the adapters' declared `formats`: a hand-written one once left
   `.ofx` out and greyed out the file the Nubank hint asks for by name.
--------------------------------------------------------------------------- */
import type { StatementFormat } from "./types";

const ACCEPT: Record<StatementFormat, readonly string[]> = {
  csv: [".csv", "text/csv"],
  ofx: [".ofx", "application/x-ofx"],
  pdf: [".pdf", "application/pdf"],
};

export const acceptList = (formats: readonly StatementFormat[]): string =>
  [...new Set(formats)].flatMap((f) => ACCEPT[f]).join(",");
