-- The app can write with its own AI. Each person has a fixed credit, counted in millionths of a US dollar.
ALTER TABLE users ADD COLUMN ai_credit integer NOT NULL DEFAULT 5000000 CHECK (ai_credit >= 0),
  ADD COLUMN writer text NOT NULL DEFAULT 'app' CHECK (writer IN ('app', 'own'));
-- People who already connected their own AI keep using it.
UPDATE users u SET writer = 'own' WHERE EXISTS (SELECT 1 FROM tokens t WHERE t.user_id = u.id AND t.last_used_at IS NOT NULL AND t.revoked_at IS NULL AND t.expires_at > now());

-- One row for each call. The highest possible price is written before the call and corrected after it.
-- Rows outlive the person, so the total stays right after someone is removed.
CREATE TABLE ai_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('issue', 'chat')),
  model text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost integer NOT NULL CHECK (cost >= 0),
  open boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_calls_user ON ai_calls (user_id, created_at);
ALTER TABLE ai_calls ENABLE ROW LEVEL SECURITY;

CREATE TABLE chat (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  text text NOT NULL,
  did jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_user ON chat (user_id, id);
ALTER TABLE chat ENABLE ROW LEVEL SECURITY;
