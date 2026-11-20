/* ---------------------------------------------------------------------------
   Who wrote a Rule, and whether the reader has confirmed it (khipu-private#416, ADR-0031).
   `author` is reader | model; precedence puts every reader Rule ahead of every
   model Rule. Existing rows were all written or approved by the reader, so they
   take the defaults: reader, confirmed.
--------------------------------------------------------------------------- */

ALTER TABLE "rules" ADD COLUMN "author" text DEFAULT 'reader' NOT NULL;
ALTER TABLE "rules" ADD COLUMN "confirmed" boolean DEFAULT true NOT NULL;
