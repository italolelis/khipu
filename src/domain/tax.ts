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

/* --- #47 --- */
/**
 * What one jurisdiction treats a Security as for tax, as the reader's scope
 * holds it (GLOSSARY § Tax classification). `MODEL` rows are proposals until
 * `confirmed`; `citation` is the document the model named.
 */
export type StoredTaxClassification = {
  securityId: string;
  jurisdiction: string;
  value: string;
  provenance: "SOURCE" | "READER" | "MODEL";
  confirmed: boolean;
  citation: string | null;
  /** `YYYY-MM-DD`. */
  setAt: string;
};
/* --- end #47 --- */
/**
 * A pack's Form inputs as they stood the day it was marked Filed (#51, ADR-0008).
 *
 * THE ONE STORED DERIVED FIGURE IN THIS FILE, and it is stored because a re-import
 * can move the figure and the transactions then cannot say what it was. `figure` is
 * what went on the form (the reader's Line override, else Khipu's), `derived` is
 * Khipu's own; null is withheld. Never refreshed by an import: it is the past.
 */
export type StoredFiledSnapshot = {
  jurisdiction: string;
  year: number;
  /** ISO date the pack was marked Filed. */
  filedOn: string;
  inputs: Record<string, { figure: number | null; derived: number | null }>;
  /**
   * The occupation the pack was prepared under (#61, ADR-0037): the Tax year's confirmed one on the day it was
   * marked Filed, null when none was confirmed. Never the profile's, which moves.
   */
  occupation: string | null;
};

/** The occupation the reader confirmed for one Tax year (#61). A year with no row has not been confirmed. */
export type StoredTaxOccupation = { year: number; occupation: string };

export interface TaxStore {
  /** Every Tax year this scope has confirmed an occupation for; the years list reads them once, not once a year. */
  occupations(): Promise<StoredTaxOccupation[]>;
  /** Confirm one year's occupation, replacing this scope's row for it. */
  setOccupation(year: number, occupation: string): Promise<void>;
  /** Take a year's confirmation back. Nothing to take back is not an error. */
  clearOccupation(year: number): Promise<void>;
  /* --- #47 --- */
  /** Every Tax classification this scope holds under one jurisdiction, confirmed or proposed. */
  classifications(jurisdiction: string): Promise<StoredTaxClassification[]>;
  /** Write one whole, replacing this scope's row for that Security and jurisdiction. */
  setClassification(row: StoredTaxClassification): Promise<void>;
  /* --- end #47 --- */
  /** Every Tax year this scope has recorded a residence for. */
  residences(): Promise<StoredTaxResidence[]>;
  /** Record one year's residence, replacing this scope's row for that year. */
  setResidence(row: StoredTaxResidence): Promise<void>;
  /**
   * This scope's marks on one pack's lines. A line never touched has no row. With no
   * year, every year's under the jurisdiction: the years list reads them once, not
   * once per year.
   */
  lineMarks(jurisdiction: string, year?: number): Promise<StoredLineMark[]>;
  /** Write one line's marks whole, replacing this scope's row for that line. */
  markLine(row: StoredLineMark): Promise<void>;
  /** This scope's marks on one pack's documents; with no year, every year's, as `lineMarks`. */
  documentMarks(jurisdiction: string, year?: number): Promise<StoredDocumentMark[]>;
  /** Write one document's marks whole, replacing this scope's row for it. */
  markDocument(row: StoredDocumentMark): Promise<void>;
  /** The snapshot taken when this pack was marked Filed, or null when it is not Filed. */
  filedSnapshot(jurisdiction: string, year: number): Promise<StoredFiledSnapshot | null>;
  /** Every Filed snapshot under one jurisdiction, for the years list's one read. */
  filedSnapshots(jurisdiction: string): Promise<StoredFiledSnapshot[]>;
  /** Store a snapshot whole, replacing this scope's for the pack (filing again re-baselines). */
  saveFiledSnapshot(row: StoredFiledSnapshot): Promise<void>;
  /** Unfiling: discard the snapshot. Nothing to discard is not an error. */
  discardFiledSnapshot(jurisdiction: string, year: number): Promise<void>;
}
