-- One page of the filtered set, newest first. Postgres.
--
-- The SQLite copy carries the shared argument: why the nine predicates are
-- repeated here rather than shared, why `limit`/`offset` beats a keyset cursor
-- on this table and what was measured, and why `t.id desc` breaks the tie.
-- `./transaction-matches.sql` beside this one carries the four dialect
-- differences, all of which apply verbatim.
--
-- TWO THINGS ARE SPECIFIC TO THIS FILE.
--
-- ONE, `limit $10 offset $11` — Postgres accepts a parameter in both, checked by
-- running it. The alternative was interpolating two integers the caller had
-- already bounded, which is the concatenation this whole exercise removed.
--
-- TWO, THE THREE FLAGS ARE REAL BOOLEANS AND ARE RETURNED UNTOUCHED. On SQLite
-- they are `integer` and `../reporting.ts` widens them; here `pg` parses
-- `boolean` to a JavaScript boolean, so this adapter needs no coercion and no
-- cast. It is the reverse of every count in this directory, and it is why
-- `store-parity.test.ts` asserts the runtime type rather than trusting either
-- file: a `::int` added here "for symmetry" would make `isInternal` the number 0
-- on one adapter and `false` on the other, and `0` and `false` are both falsy,
-- so nothing on screen would change until something compared with `===`.
select
  t.id              as "id",
  t.date            as "date",
  t.amount          as "amount",
  t.currency        as "currency",
  t.description     as "description",
  t.counterparty    as "counterparty",
  t.category_id     as "categoryId",
  t.account_id      as "accountId",
  t.is_internal     as "isInternal",
  t.manual_category as "manualCategory",
  t.is_manual       as "isManual",
  t.note            as "note",
  t.subscription_id as "subscriptionId",
  t.country         as "country",
  t.original_amount   as "originalAmount",
  t.original_currency as "originalCurrency"
from transactions t
where t.user_id = $1
  and ($2 <> 'uncategorised' or (
        t.category_id is null
        and t.is_internal = false
        and not exists (
          select 1 from transaction_splits ts
           where ts.transaction_id = t.id and ts.user_id = t.user_id
        )
        and not exists (
          select 1 from accounts peer
           where peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
             and peer.kind in ('brokerage', 'pension')
        )
        /* A SHARE TRADE IS NOT UNFILED WORK. Cashflow folds a trade by its movement and ignores its
           Category, so filing one changes no figure — and the review queue offered an income
           Category for a sale. A row that carries a quantity of shares is the same thing when
           its adapter did not say `trade` and no money left: its proceeds are never income. A PAYMENT
           with a quantity stays (a bank debit a crypto export matched to a coin): spending counts
           it, so it has to be findable and fileable. A coupon names an ISIN and moves none.
           Every copy of this predicate has the clause. */
        and coalesce(t.movement, '') <> 'trade'
        and (t.quantity is null or t.amount < 0)
      ))
  and ($2 <> 'internal' or t.is_internal = true)
  and ($3::text is null or (
        lower(t.description) like lower('%' || $3 || '%')
        or lower(coalesce(t.counterparty, '')) like lower('%' || $3 || '%')
      ))
  and ($4::text is null
       or ($4 = 'none' and (
             t.category_id is null
             and t.is_internal = false
             and not exists (
               select 1 from transaction_splits ts
                where ts.transaction_id = t.id and ts.user_id = t.user_id
             )
             and not exists (
               select 1 from accounts peer
                where peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
                  and peer.kind in ('brokerage', 'pension')
             )
             and coalesce(t.movement, '') <> 'trade'
             and (t.quantity is null or t.amount < 0)
           ))
       or ($4 <> 'none' and t.category_id in (
             with recursive subtree(id) as (
               select c.id from categories c
                where c.user_id = $1 and c.id = $4
               union
               select c.id from categories c
                 join subtree s on c.parent_id = s.id
                where c.user_id = $1
             )
             select id from subtree
           )))
  and ($5::text is null or t.account_id = $5)
  and ($6::text is null or t.date >= $6)
  and ($7::text is null or t.date <= $7)
  and ($9::text is null or (t.security_id is not null and t.amount > 0))
  and ($10::text is null or t.category_id in (
        select c.id from categories c where c.user_id = $1 and c.bucket = $10
      ))
  and ($8::text is null
       or ($8 = 'in' and t.amount > 0)
       or ($8 = 'out' and t.amount < 0))
  /* A BUCKET OR A DIRECTION IS A QUESTION ABOUT MONEY THAT COUNTED, so it leaves out the legs
     of a move between the reader's own accounts, which every figure the Overview tiles
     link from leaves out too. Without this a "Discretionary" link listed transfers filed
     under a variable Category and totalled more than the tile. The Internal tab keeps
     them, narrowed or not, because that is where they are looked for. */
  and ($2 = 'internal' or ($10::text is null and $8::text is null) or t.is_internal = false)
  -- The keyset form (khipu-private#243); see the SQLite copy for why `date` needs no coalesce. `$12` is cast because `is null`
  -- alone leaves its type undetermined, and it is compared to an integer id.
  and ($11::text is null
       or t.date < $11
       or (t.date = $11 and t.id < $12::int))
order by t.date desc, t.id desc
limit $13 offset $14
