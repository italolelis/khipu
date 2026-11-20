-- Count stale securities once, only while this user holds positive shares.
-- The identity matches securityKeyFor in src/lib/prices/sync.ts.
select count(*) as "n"
from securities s
where s.symbol is not null
  and (select max(p.date) from prices p where p.symbol = s.symbol) < @cutoff
  and exists (
    select 1 from holdings h
    where h.user_id = @userId and h.shares > 0
      and s.id = case
        when h.isin is not null and h.isin <> '' then upper(h.isin)
        when h.asset_class = 'crypto' then 'coin:' || upper(coalesce(h.symbol_hint, h.name))
        else 'name:' || substr(lower(h.name), 1, 60)
      end
  )
