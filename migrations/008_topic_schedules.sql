-- Each topic can have its own days and time. An issue remembers which topics it covered, and can wait until its time.
ALTER TABLE issues ADD COLUMN covers text[] NOT NULL DEFAULT '{}', ADD COLUMN arrives_at timestamptz;
-- Until now one issue covered every topic of its magazine for that day.
UPDATE issues i SET covers = ARRAY(SELECT lower(c->>'name') FROM jsonb_array_elements(coalesce(m.settings->'categories', '[]'::jsonb)) c WHERE (c->>'count')::int > 0)
FROM magazines m WHERE m.id = i.magazine_id;
