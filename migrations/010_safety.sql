-- Every message is checked before the AI answers. The check is a call of its own.
ALTER TABLE ai_calls DROP CONSTRAINT ai_calls_kind_check, ADD CONSTRAINT ai_calls_kind_check CHECK (kind IN ('issue', 'chat', 'check'));

-- What was stopped: the kind of problem and the time, never the words.
CREATE TABLE flags (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('chat', 'issue')),
  category text NOT NULL,
  found_by text NOT NULL CHECK (found_by IN ('words', 'ai')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX flags_user ON flags (user_id, created_at);
ALTER TABLE flags ENABLE ROW LEVEL SECURITY;
