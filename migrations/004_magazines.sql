-- One library holds several magazines, each with its own look, reading style, content and schedule.
CREATE TABLE magazines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX magazines_user ON magazines (user_id, created_at);

-- Everyone keeps what they had: their old preferences become a first magazine called Five Minutes.
INSERT INTO magazines (user_id, name, settings)
SELECT u.id, 'Five Minutes', CASE WHEN p.data IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
  'level', coalesce(p.data->>'level', 'beginner'),
  'notes', coalesce(p.data->>'notes', ''),
  'length', CASE WHEN p.data->>'length' = 'deep' THEN 'long' ELSE 'short' END,
  'categories', coalesce((
    SELECT jsonb_agg(jsonb_build_object('name', c.t->>'name', 'goal', coalesce(c.t->>'goal', ''), 'count',
      CASE WHEN NOT c.on_ THEN 0
           WHEN c.rank = 1 THEN greatest(1, (p.data->>'lessonsPerIssue')::int - c.total + 1)
           WHEN c.rank <= (p.data->>'lessonsPerIssue')::int THEN 1 ELSE 0 END) ORDER BY c.n)
    FROM (SELECT t, n, (t->>'active')::boolean AS on_,
            count(*) FILTER (WHERE (t->>'active')::boolean) OVER (ORDER BY n) AS rank,
            count(*) FILTER (WHERE (t->>'active')::boolean) OVER () AS total
          FROM jsonb_array_elements(p.data->'topics') WITH ORDINALITY AS x(t, n)) c), '[]'::jsonb)) END
FROM users u LEFT JOIN preferences p ON p.user_id = u.id;
UPDATE preferences SET data = jsonb_build_object('timezone', coalesce(data->>'timezone', 'UTC'));

ALTER TABLE issues
  ADD COLUMN magazine_id uuid REFERENCES magazines ON DELETE CASCADE,
  ADD COLUMN title text NOT NULL DEFAULT '',
  ADD COLUMN length text NOT NULL DEFAULT 'short' CHECK (length IN ('bites', 'short', 'long')),
  ADD COLUMN draft boolean NOT NULL DEFAULT false,
  ADD COLUMN look jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN feel text CHECK (feel IN ('easy', 'right', 'hard')),
  ADD COLUMN feedback text NOT NULL DEFAULT '';
UPDATE issues i SET magazine_id = m.id FROM magazines m WHERE m.user_id = i.user_id;
ALTER TABLE issues ALTER COLUMN magazine_id SET NOT NULL;
ALTER TABLE issues DROP CONSTRAINT issues_user_id_number_key;
ALTER TABLE issues DROP CONSTRAINT issues_user_id_date_content_hash_key;
ALTER TABLE issues ADD UNIQUE (magazine_id, number);
ALTER TABLE issues ADD UNIQUE (magazine_id, date, content_hash);
CREATE INDEX issues_user ON issues (user_id, date);

ALTER TABLE lessons DROP CONSTRAINT lessons_position_check;
ALTER TABLE lessons ADD CHECK (position BETWEEN 0 AND 11);
ALTER TABLE lessons
  ADD COLUMN kind text NOT NULL DEFAULT 'lesson' CHECK (kind IN ('lesson', 'fact', 'question', 'code', 'quote', 'word')),
  ADD COLUMN takeaways jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN sections jsonb NOT NULL DEFAULT '[]';

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  magazine_id uuid NOT NULL REFERENCES magazines ON DELETE CASCADE,
  date date NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'skipped', 'done')),
  by_owner boolean NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plans_user ON plans (user_id, date);

CREATE TABLE requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  text text NOT NULL,
  reply text,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz
);
CREATE INDEX requests_user ON requests (user_id, created_at);

ALTER TABLE magazines ENABLE ROW LEVEL SECURITY;
ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE requests ENABLE ROW LEVEL SECURITY;
