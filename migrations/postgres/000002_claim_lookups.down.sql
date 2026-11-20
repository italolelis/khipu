/* ---------------------------------------------------------------------------
   Back to the correlated-subquery view, and drop the claim indexes.

   THE BODY BELOW IS COPIED FROM `000001_baseline.up.sql` RATHER THAN RETYPED,
   by a script, because a down migration that restores a slightly different view
   is worse than one that fails: it would leave a database that works, reports
   the same version, and computes claims by rules nobody reviewed.
--------------------------------------------------------------------------- */

CREATE OR REPLACE VIEW transaction_allocations AS
  -- transaction_allocations ae4b7bdb470c
  SELECT
    sp.transaction_id      AS transaction_id,
    sp.id                  AS allocation_id,
    t.user_id              AS user_id,
    t.account_id           AS account_id,
    t.date                 AS date,
    sp.amount              AS amount,
    /* THE TRANSACTION'S CURRENCY, ON EVERY PART OF IT. A split divides one
       payment, so each part is denominated in whatever the payment was — and
       until this was here the rollup reading this view had no way to know a row
       was not in the reader's money, and summed it as though it were. */
    t.currency             AS currency,
    sp.category_id         AS category_id,
    t.is_internal          AS is_internal,
    t.transfer_peer_account_id AS transfer_peer_account_id,
    t.description          AS description,
    t.counterparty         AS counterparty,
    t.security_id          AS security_id,
    1                      AS is_split,
    CASE
      WHEN COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.split_id = sp.id OR (pc.split_id IS NULL AND pc.transaction_id = t.id))
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ) IS NOT NULL THEN 'property'
      WHEN (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1) IS NOT NULL THEN 'grant'
      ELSE NULL
    END
                           AS claimed_by_kind,
    COALESCE(COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.split_id = sp.id OR (pc.split_id IS NULL AND pc.transaction_id = t.id))
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ), (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1))
                           AS claimed_by_id
  FROM transaction_splits sp
  JOIN transactions t ON t.id = sp.transaction_id AND t.user_id = sp.user_id
UNION ALL
  SELECT
    t.id, NULL, t.user_id, t.account_id, t.date, t.amount, t.currency, t.category_id,
    t.is_internal, t.transfer_peer_account_id, t.description, t.counterparty,
    t.security_id, 0,
    CASE
      WHEN COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.transaction_id = t.id AND pc.split_id IS NULL)
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ) IS NOT NULL THEN 'property'
      WHEN (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1) IS NOT NULL THEN 'grant'
      ELSE NULL
    END,
    COALESCE(COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.transaction_id = t.id AND pc.split_id IS NULL)
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ), (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1))
  FROM transactions t
  WHERE NOT EXISTS (
    SELECT 1 FROM transaction_splits sp
     WHERE sp.transaction_id = t.id AND sp.user_id = t.user_id
  )
;

DROP INDEX "le_user_tx";
DROP INDEX "pi_user_tx";
DROP INDEX "pc_user_split";
DROP INDEX "pc_user_tx";
