-- A day can hold any number of issues. Issues are identified by number.
-- The same content on the same date is still stored only once, so a retry cannot create a copy.
ALTER TABLE issues DROP CONSTRAINT issues_user_id_date_key;
ALTER TABLE issues ADD UNIQUE (user_id, date, content_hash);
