/* ---------------------------------------------------------------------------
   What a Goal is FOR (khipu-private#286). Accepting the emergency suggestion records
   `purpose = 'emergency'`, so the ladder knows the candidate is taken up without
   matching on a name, and deleting that Goal brings the candidate back. Nullable,
   so existing Goals stay NULL and an edit that never sends it never clears it.
--------------------------------------------------------------------------- */

ALTER TABLE "goals" ADD COLUMN "purpose" text;
