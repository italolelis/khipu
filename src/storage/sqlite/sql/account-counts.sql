-- What one account holds: three counts, for the confirmation before a
-- delete. SQLite.
--
-- SCOPED TWICE, ON THE ACCOUNT ID AND ON THE USER ID, though the caller has
-- already confirmed ownership with `store.accounts.find`. Belt and braces —
-- the same defensive shape `requireOwnedAccount` uses in the write adapters —
-- because a count against another user's account id is a wrong number with
-- nothing on screen to say so.
select
  (select count(*) from transactions where account_id = @accountId and user_id = @userId) as "transactions",
  (select count(*) from balances     where account_id = @accountId and user_id = @userId) as "balances",
  (select count(*) from holdings     where account_id = @accountId and user_id = @userId) as "holdings"
