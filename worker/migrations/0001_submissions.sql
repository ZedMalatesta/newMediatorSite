-- Every form request, stored before anyone is told about it (rule B1).
CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,             -- the answers, as JSON
  received_at TEXT NOT NULL,      -- the server's clock, not the visitor's
  -- The consent record (rule B4): when is received_at.
  page TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  -- When each channel accepted it; null until it has.
  telegram_sent_at TEXT,
  email_sent_at TEXT
);

CREATE INDEX submissions_received_at ON submissions (received_at);
