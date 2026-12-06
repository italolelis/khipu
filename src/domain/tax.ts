/**
 * The Tax pack's reader state (#46, ADR-0036): what the reader said, and nothing
 * Khipu derived.
 *
 * A FORM INPUT IS NEVER STORED HERE. It is arithmetic over the transactions and
 * recomputed on every read, so a re-import moves it the way it moves every other
 * figure. What is stored is what the transactions cannot give back: where the
 * reader lived in a Tax year, which lines they have entered into their filing
 * tool, a Line override they typed, and which documents they have gathered.
 *
 * KEYED BY PACK, the jurisdiction and the year together. A line key is declared
 * by one jurisdiction's forms and means nothing under another's, so a tick made
 * while resident in one country is not carried into a pack built for another.
 *
 * Every list is small and bounded by the reader's own effort, so none takes a
 * window (`./state-provisions.ts` argues the same).
 */

/** Where the reader lived for tax in one Tax year, as they recorded it. */
export type StoredTaxResidence = {
  year: number;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** The year the reader moved: unsupported, so its pack shows no figures. */
  changedResidence: boolean;
};

/** The reader's marks on one Form line of one pack. */
export type StoredLineMark = {
  jurisdiction: string;
  year: number;
  lineKey: string;
  entered: boolean;
  /** A Line override, in the pack's currency; null for none. */
  override: number | null;
};

/** The reader's marks on one document of one pack's checklist. */
export type StoredDocumentMark = {
  jurisdiction: string;
  year: number;
  documentKey: string;
  gathered: boolean;
  note: string | null;
};

export interface TaxStore {
  /** Every Tax year this scope has recorded a residence for. */
  residences(): Promise<StoredTaxResidence[]>;
  /** Record one year's residence, replacing this scope's row for that year. */
  setResidence(row: StoredTaxResidence): Promise<void>;
  /** This scope's marks on one pack's lines. A line never touched has no row. */
  lineMarks(jurisdiction: string, year: number): Promise<StoredLineMark[]>;
  /** Write one line's marks whole, replacing this scope's row for that line. */
  markLine(row: StoredLineMark): Promise<void>;
  /** This scope's marks on one pack's documents. */
  documentMarks(jurisdiction: string, year: number): Promise<StoredDocumentMark[]>;
  /** Write one document's marks whole, replacing this scope's row for it. */
  markDocument(row: StoredDocumentMark): Promise<void>;
}
