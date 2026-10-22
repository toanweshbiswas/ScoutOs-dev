-- Every account fetches up to 300 full profiles a day by default (was 60). Existing accounts move to 300 too;
-- anyone can still lower theirs in Runs. Pacing between profiles and LinkedIn's own slow-down signals are unchanged.
alter table linkedin_accounts alter column daily_cap set default 300;
update linkedin_accounts set daily_cap = 300, updated_at = now() where daily_cap <> 300;
