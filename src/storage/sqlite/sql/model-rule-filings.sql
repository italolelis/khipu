-- What each UNCONFIRMED MODEL Rule has filed, per currency. SQLite. khipu-private#418.
--
-- THE ROWS ARE THE ONES THE RULE IS THE REASON FOR (`transactions.rule_id`), the
-- same attribution `./transactions-by-rule.sql` argues for: counting the Category
-- would report rows a human or another Rule filed there.
--
-- ONE ROW PER (rule, currency): summing a EUR and a USD amount into one total is a
-- number that means nothing and looks fine. A Rule that has filed nothing yet
-- has no row; the caller keeps it in the list with an empty `filed`.
--
-- `confirmed = 0`: the column is an integer boolean here and a real boolean on
-- Postgres, where `confirmed = 0` is a hard error (AGENTS.md § Persistence).
select
  t.rule_id as "ruleId",
  t.currency as "currency",
  count(*) as "count",
  sum(t.amount) as "total"
from transactions t
join rules r on r.id = t.rule_id and r.user_id = t.user_id
where t.user_id = @userId
  and r.author = 'model'
  and r.confirmed = 0
group by t.rule_id, t.currency
order by t.rule_id, t.currency
