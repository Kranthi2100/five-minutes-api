-- Problems the app hits in someone's browser, so the owner can see them. No page content, only where and what.
CREATE TABLE app_errors (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid REFERENCES users ON DELETE SET NULL,
  at text NOT NULL,
  message text NOT NULL,
  agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_errors_time ON app_errors (created_at DESC);
ALTER TABLE app_errors ENABLE ROW LEVEL SECURITY;
