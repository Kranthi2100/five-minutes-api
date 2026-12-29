CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE CHECK (username = lower(username)),
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Only SHA-256 hashes of session ids and tokens are stored, so a leaked database cannot be used to sign in.
CREATE TABLE sessions (
  id_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  hint text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX tokens_user ON tokens (user_id);

CREATE TABLE preferences (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  date date NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  inks smallint NOT NULL CHECK (inks BETWEEN 0 AND 5),
  art smallint NOT NULL CHECK (art BETWEEN 0 AND 5),
  content_hash text NOT NULL,
  token_id uuid REFERENCES tokens ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, date),
  UNIQUE (user_id, number)
);

CREATE TABLE lessons (
  issue_id uuid NOT NULL REFERENCES issues ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 2),
  topic text NOT NULL,
  title text NOT NULL,
  minutes smallint NOT NULL,
  body text NOT NULL,
  quote text NOT NULL DEFAULT '',
  code text NOT NULL DEFAULT '',
  question text NOT NULL,
  answer text NOT NULL,
  read_at timestamptz,
  PRIMARY KEY (issue_id, position)
);
