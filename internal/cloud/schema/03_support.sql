CREATE TABLE public_status(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  notice TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
) STRICT;
INSERT INTO public_status(singleton) VALUES(1);

CREATE TABLE service_status(
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK(category IN ('app','line')),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown',
  detail TEXT NOT NULL DEFAULT '',
  checked_at INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO service_status(id,category,name) VALUES
('direct','line','直连线路'), ('alternate','line','备用线路'),
('chatgpt','app','ChatGPT'), ('claude','app','Claude'), ('gemini','app','Gemini'),
('aistudio','app','AI Studio'), ('notebooklm','app','NotebookLM'),
('codex','app','Codex'), ('antigravity','app','Antigravity'), ('cursor','app','Cursor'),
('github','app','GitHub'), ('google','app','Google'), ('youtube','app','YouTube'),
('netflix','app','Netflix'), ('spotify','app','Spotify'), ('discord','app','Discord'),
('telegram','app','Telegram'), ('tiktok','app','TikTok'), ('instagram','app','Instagram');

CREATE TABLE tickets(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  subject TEXT NOT NULL CHECK(length(subject) BETWEEN 2 AND 60),
  status TEXT NOT NULL CHECK(status IN ('open','answered','closed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX tickets_user ON tickets(user_id,updated_at DESC);
CREATE INDEX tickets_recent ON tickets(updated_at DESC);
CREATE TABLE messages(
  id INTEGER PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 2 AND 2000),
  author TEXT NOT NULL CHECK(author IN ('user','admin')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX messages_ticket ON messages(ticket_id,id);
