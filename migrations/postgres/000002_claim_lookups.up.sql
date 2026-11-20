/* ---------------------------------------------------------------------------
   The claim lookups, indexed — and the view rewritten so they run once.

   WHAT WAS WRONG, MEASURED ON A COPY OF A REAL DATABASE. `monthly-spend.sql`
   filters on `transaction_allocations.claimed_by_kind`, and the view derived
   that column with eight correlated scalar subqueries per row: four for the
   kind and the same four again for the id. Postgres executed every one of them
   for all 10,000 transactions, each a `Seq Scan` + `Sort` + `Limit` over tables
   holding eight, forty-seven and two rows. The result was over 100k buffer hits and
   1.9 s to return 1,000 rows, which was roughly seventy per cent of the
   overview page.

   WHY THIS DIVERGES FROM THE SQLITE VIEW, DELIBERATELY. The correlated form is
   not a mistake — it is tuned for SQLite, which skips an unreferenced column, so
   the hot readers there name only the kind and pay for four subqueries rather
   than eight. `src/db/allocations.ts` measures that at 48.8 ms and records that
   an index made the previous version slower. Postgres has no equivalent
   skipping, and it has `LATERAL`, which SQLite does not. ADR-0004 anticipated
   exactly this: on Postgres "the view is declared in SQL and versioned like
   everything else", and the detect-stale-and-replace machinery "has no Postgres
   counterpart".

   So the two bodies are now different SQL that must return identical rows.
   `rollup-dialects.test.ts` and `store-parity.test.ts` are what hold that true;
   the marker comment from `src/db/allocations.ts` is deliberately NOT copied
   here, because carrying a hash of the SQLite body over a body that is not it
   would be a claim that the two are the same file.

   WHAT THE REWRITE CHANGES AND WHAT IT DOES NOT. Each lookup becomes one
   `LEFT JOIN LATERAL` evaluated once per row, and the kind and the id are read
   off the same result instead of recomputing it — eight subqueries become four.
   Every predicate, every `ORDER BY` and the COALESCE precedence are carried over
   character for character, because the order is load-bearing: `allocations.ts`
   says "nothing should ever match both... but if one ever did, a kind saying
   property beside an id belonging to a grant would send every consumer to the
   wrong row, silently."

   `CREATE OR REPLACE VIEW` RATHER THAN DROP AND CREATE, and that is a guard
   rather than a convenience: Postgres refuses to replace a view whose column
   names, types or order have changed. If this rewrite altered the shape by
   accident, this statement fails instead of succeeding against a changed
   contract.
--------------------------------------------------------------------------- */

CREATE INDEX "pc_user_tx" ON "property_costs" ("user_id","transaction_id");
CREATE INDEX "pc_user_split" ON "property_costs" ("user_id","split_id");
CREATE INDEX "pi_user_tx" ON "property_instalments" ("user_id","transaction_id");
CREATE INDEX "le_user_tx" ON "loan_events" ("user_id","transaction_id");

CREATE OR REPLACE VIEW transaction_allocations AS
  -- Postgres-only body. See the header; the SQLite view is built by
  -- src/db/allocations.ts and is deliberately shaped differently.
  SELECT
    sp.transaction_id      AS transaction_id,
    sp.id                  AS allocation_id,
    t.user_id              AS user_id,
    t.account_id           AS account_id,
    t.date                 AS date,
    sp.amount              AS amount,
    /* THE TRANSACTION'S CURRENCY, ON EVERY PART OF IT. A split divides one
       payment, so each part is denominated in whatever the payment was. */
    t.currency             AS currency,
    sp.category_id         AS category_id,
    t.is_internal          AS is_internal,
    t.transfer_peer_account_id AS transfer_peer_account_id,
    t.description          AS description,
    t.counterparty         AS counterparty,
    t.security_id          AS security_id,
    1                      AS is_split,
    CASE
      WHEN COALESCE(pcx.property_id, pix.property_id, lex.property_id) IS NOT NULL
        THEN 'property'
      WHEN lqx.grant_id IS NOT NULL THEN 'grant'
      ELSE NULL
    END                    AS claimed_by_kind,
    COALESCE(pcx.property_id, pix.property_id, lex.property_id, lqx.grant_id)
                           AS claimed_by_id
  FROM transaction_splits sp
  JOIN transactions t ON t.id = sp.transaction_id AND t.user_id = sp.user_id
  LEFT JOIN LATERAL (
    SELECT pc.property_id FROM property_costs pc
     WHERE pc.user_id = t.user_id
       AND (pc.split_id = sp.id OR (pc.split_id IS NULL AND pc.transaction_id = t.id))
     ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1
  ) pcx ON TRUE
  LEFT JOIN LATERAL (
    SELECT pi.property_id FROM property_instalments pi
     WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
     ORDER BY pi.property_id LIMIT 1
  ) pix ON TRUE
  LEFT JOIN LATERAL (
    SELECT l.property_id FROM loan_events le
       JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
     WHERE le.user_id = t.user_id AND le.transaction_id = t.id
       AND l.property_id IS NOT NULL
     ORDER BY l.property_id LIMIT 1
  ) lex ON TRUE
  LEFT JOIN LATERAL (
    SELECT lq.grant_id FROM liquidations lq
     WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
     ORDER BY lq.grant_id LIMIT 1
  ) lqx ON TRUE
UNION ALL
  SELECT
    t.id, NULL, t.user_id, t.account_id, t.date, t.amount, t.currency, t.category_id,
    t.is_internal, t.transfer_peer_account_id, t.description, t.counterparty,
    t.security_id, 0,
    CASE
      WHEN COALESCE(pcx.property_id, pix.property_id, lex.property_id) IS NOT NULL
        THEN 'property'
      WHEN lqx.grant_id IS NOT NULL THEN 'grant'
      ELSE NULL
    END,
    COALESCE(pcx.property_id, pix.property_id, lex.property_id, lqx.grant_id)
  FROM transactions t
  LEFT JOIN LATERAL (
    /* THE WHOLE-TRANSACTION MATCH, which is narrower than the split one above:
       a cost bound to a specific split must not claim the undivided payment. */
    SELECT pc.property_id FROM property_costs pc
     WHERE pc.user_id = t.user_id
       AND pc.transaction_id = t.id AND pc.split_id IS NULL
     ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1
  ) pcx ON TRUE
  LEFT JOIN LATERAL (
    SELECT pi.property_id FROM property_instalments pi
     WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
     ORDER BY pi.property_id LIMIT 1
  ) pix ON TRUE
  LEFT JOIN LATERAL (
    SELECT l.property_id FROM loan_events le
       JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
     WHERE le.user_id = t.user_id AND le.transaction_id = t.id
       AND l.property_id IS NOT NULL
     ORDER BY l.property_id LIMIT 1
  ) lex ON TRUE
  LEFT JOIN LATERAL (
    SELECT lq.grant_id FROM liquidations lq
     WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
     ORDER BY lq.grant_id LIMIT 1
  ) lqx ON TRUE
  WHERE NOT EXISTS (
    SELECT 1 FROM transaction_splits sp
     WHERE sp.transaction_id = t.id AND sp.user_id = t.user_id
  )
;
