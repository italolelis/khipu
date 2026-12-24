/* ---------------------------------------------------------------------------
   Staged Imports, as the domain sees them (khipu-private#249; GLOSSARY.md § Staged Import).
   The table is `staged_imports`; the only caller is `src/services/imports.ts`.

   THE METADATA AND THE BYTES ARE TWO READS. A status check or a `GET` shows the
   preview and never needs the Statement, which can be ten megabytes; only the
   commit does. Selecting the blob on every read would make polling a staged
   import as heavy as uploading it.

   TIME COMES FROM THE CALLER, as `./idempotency.ts` does, unix seconds. The
   adapter never decides what "expired" means: `deleteExpired` is handed the
   instant and removes every row whose `expiresAt` is at or before it, which is
   what makes the one-hour lifetime a fact the Service owns and a test can move.

   `find` DOES NOT HIDE AN EXPIRED ROW. Whether a row that has outlived its hour
   still counts is the Service's rule, applied to `expiresAt`; this port only
   stores and removes.
--------------------------------------------------------------------------- */

export type StoredStagedImport = {
  id: string;
  fileName: string;
  /** The adapter the preview was parsed with; the commit uses exactly this one. */
  sourceId: string;
  /** The plan as JSON text. */
  preview: string;
  createdAt: number;
  expiresAt: number;
};

export type NewStagedImport = Omit<StoredStagedImport, "id"> & { bytes: Uint8Array };

export interface StagedImportWrites {
  create(row: NewStagedImport): Promise<StoredStagedImport>;
  /** The row without its bytes, or undefined when it is absent or another user's. */
  find(id: string): Promise<StoredStagedImport | undefined>;
  /** The Statement exactly as received, or undefined when absent or another user's. */
  readBytes(id: string): Promise<Uint8Array | undefined>;
  remove(id: string): Promise<void>;
  /** Delete this user's rows whose `expiresAt` is at or before `now`; returns how many. */
  deleteExpired(now: number): Promise<number>;
  /** How many of this user's rows are still live at `now`, that is `expiresAt` after it. The cap on holding them is the Service's. */
  countLive(now: number): Promise<number>;
}
