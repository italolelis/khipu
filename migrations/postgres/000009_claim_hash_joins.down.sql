/* ---------------------------------------------------------------------------
   Back to the LATERAL view body of 000002. The body below is COPIED from
   `000002_claim_lookups.up.sql` by a script rather than retyped, for the reason
   000002's own down gives: a down that restores a slightly different view is
   worse than one that fails.
--------------------------------------------------------------------------- */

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
