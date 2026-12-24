/* ---------------------------------------------------------------------------
   EACH ACCOUNT'S LATEST DAY HAS ITS OWN INDEX (#135). The SQLite file carries
   the argument.
--------------------------------------------------------------------------- */

CREATE INDEX "tx_account_user_date" ON "transactions" USING btree ("account_id","user_id","date");
