/* ---------------------------------------------------------------------------
   The claim lookups, resolved by hash join instead of per row (khipu-private#190).

   WHAT WAS STILL WRONG AFTER 000002. Four LEFT JOIN LATERAL ... LIMIT 1 per
   row is correct and is still a nested loop: every row of the view probes four
   tiny tables, and, worse, a LEFT JOIN LATERAL with a LIMIT can never be
   removed by the planner, so a reader that wants only `category_id` pays for
   every claim anyway. Measured on a copy of a real database: `claim-counts.sql`
   ~47 ms, and `category-rows.sql` made 55 passes over the view.

   WHAT THIS DOES. Each lateral becomes a derived table that is GROUPED on the
   key the lateral filtered on, taking `min(property_id)` / `min(grant_id)` —
   which is exactly `ORDER BY property_id LIMIT 1`. The planner can hash-join
   these (they hold eight, forty-seven, two and a handful of rows) and, because
   a grouped derived table is provably unique on its group key, it can REMOVE
   the join entirely when the query does not read the claim columns.

   PRECEDENCE IS CARRIED OVER EXACTLY, and it is the load-bearing part:
   `src/db/allocations.ts` says a kind belonging to one claimant beside an id
   belonging to another "would send every consumer to the wrong row, silently".
     - the COALESCE order is property_cost, property_instalment, loan_event,
       liquidation, unchanged;
     - for a split, a cost bound to THAT split beats a cost bound to the whole
       transaction (`ORDER BY (pc.split_id IS NULL)`), which is
       `coalesce(pc_split, pc_tx)` — a cost's `property_id` is NOT NULL, so a
       present split-level row can never be a NULL that falls through;
     - for an undivided transaction only `split_id IS NULL` costs count.
   `CREATE OR REPLACE VIEW` refuses a changed column list, which is the guard
   that the shape is the same. The old body is proved against this one row for
   row, both directions, in the commit message.
--------------------------------------------------------------------------- */

CREATE OR REPLACE VIEW transaction_allocations AS
  -- Postgres-only body. See the header; the SQLite view is built by
  -- src/db/allocations.ts and is deliberately shaped differently.
  WITH
    pc_split AS (
      SELECT user_id, split_id, min(property_id) AS property_id
        FROM property_costs WHERE split_id IS NOT NULL GROUP BY user_id, split_id
    ),
    pc_whole AS (
      SELECT user_id, transaction_id, min(property_id) AS property_id
        FROM property_costs WHERE split_id IS NULL GROUP BY user_id, transaction_id
    ),
    pi_tx AS (
      SELECT user_id, transaction_id, min(property_id) AS property_id
        FROM property_instalments GROUP BY user_id, transaction_id
    ),
    le_tx AS (
      SELECT le.user_id, le.transaction_id, min(l.property_id) AS property_id
        FROM loan_events le
        JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
       WHERE l.property_id IS NOT NULL
       GROUP BY le.user_id, le.transaction_id
    ),
    lq_tx AS (
      SELECT user_id, transaction_id, min(grant_id) AS grant_id
        FROM liquidations GROUP BY user_id, transaction_id
    )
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
      WHEN COALESCE(pcs.property_id, pcw.property_id, pix.property_id, lex.property_id) IS NOT NULL
        THEN 'property'
      WHEN lqx.grant_id IS NOT NULL THEN 'grant'
      ELSE NULL
    END                    AS claimed_by_kind,
    COALESCE(pcs.property_id, pcw.property_id, pix.property_id, lex.property_id, lqx.grant_id)
                           AS claimed_by_id
  FROM transaction_splits sp
  JOIN transactions t ON t.id = sp.transaction_id AND t.user_id = sp.user_id
  LEFT JOIN pc_split pcs ON pcs.user_id = t.user_id AND pcs.split_id = sp.id
  LEFT JOIN pc_whole pcw ON pcw.user_id = t.user_id AND pcw.transaction_id = t.id
  LEFT JOIN pi_tx pix ON pix.user_id = t.user_id AND pix.transaction_id = t.id
  LEFT JOIN le_tx lex ON lex.user_id = t.user_id AND lex.transaction_id = t.id
  LEFT JOIN lq_tx lqx ON lqx.user_id = t.user_id AND lqx.transaction_id = t.id
UNION ALL
  SELECT
    t.id, NULL, t.user_id, t.account_id, t.date, t.amount, t.currency, t.category_id,
    t.is_internal, t.transfer_peer_account_id, t.description, t.counterparty,
    t.security_id, 0,
    CASE
      WHEN COALESCE(pcw.property_id, pix.property_id, lex.property_id) IS NOT NULL
        THEN 'property'
      WHEN lqx.grant_id IS NOT NULL THEN 'grant'
      ELSE NULL
    END,
    COALESCE(pcw.property_id, pix.property_id, lex.property_id, lqx.grant_id)
  FROM transactions t
  /* THE WHOLE-TRANSACTION MATCH, narrower than the split one above: a cost
     bound to a specific split must not claim the undivided payment, and
     `pc_whole` only ever holds costs with no split. */
  LEFT JOIN pc_whole pcw ON pcw.user_id = t.user_id AND pcw.transaction_id = t.id
  LEFT JOIN pi_tx pix ON pix.user_id = t.user_id AND pix.transaction_id = t.id
  LEFT JOIN le_tx lex ON lex.user_id = t.user_id AND lex.transaction_id = t.id
  LEFT JOIN lq_tx lqx ON lqx.user_id = t.user_id AND lqx.transaction_id = t.id
  WHERE NOT EXISTS (
    SELECT 1 FROM transaction_splits sp
     WHERE sp.transaction_id = t.id AND sp.user_id = t.user_id
  )
;
