-- The first account runs the library server. It can invite people, who each get a private library of their own.
ALTER TABLE users ADD COLUMN owner boolean NOT NULL DEFAULT false, ADD COLUMN backed_up_at timestamptz;
UPDATE users SET owner = true WHERE id = (SELECT id FROM users ORDER BY created_at, id LIMIT 1);

-- An invite works once and expires. Only its hash is stored.
CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  hint text NOT NULL,
  code_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
ALTER TABLE invites ENABLE ROW LEVEL SECURITY;
