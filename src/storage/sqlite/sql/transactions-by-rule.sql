-- How many transactions one rule is currently the reason for. SQLite.
--
-- WHAT A DELETE WOULD RELEASE, AND WHY IT HAS TO BE READ BEFORE THE WRITE.
-- Deleting a rule re-runs the whole sweep, because a row filed by a rule that no
-- longer exists is a row nobody can explain — so the figure cannot be derived
-- from what the delete did. It is read first and shown first, which is the same
-- two-halves shape `categoryImpact` and `reparentImpact` take: say what WOULD
-- change, then change it.
--
-- IT COUNTS `rule_id` AND NOT `category_id`, which is the distinction the screen
-- is about. A transaction filed under Groceries may have got there from any of
-- four rules or from a human; `rule_id` is the audit trail saying which, and it
-- is what a delete releases. Counting the category would report every
-- transaction in it, most of which the rule had nothing to do with.
--
-- `count(*)` RATHER THAN `exists`, UNLIKE `./has-transactions.sql`, because the
-- caller needs the number and not the fact. The sentence is "3 transactions go
-- back to uncategorised", and a reader deciding whether to delete a rule needs
-- the scale of it.
select count(*) as "transactions"
  from transactions t
 where t.user_id = @userId
   and t.rule_id = @ruleId
