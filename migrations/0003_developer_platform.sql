PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS developer_projects (
  project_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE (user_id, name),
  UNIQUE (user_id, domain)
);

CREATE INDEX IF NOT EXISTS idx_developer_projects_user
  ON developer_projects(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS developer_api_keys (
  key_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT,
  revoked_at TEXT,
  FOREIGN KEY (project_id) REFERENCES developer_projects(project_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_developer_api_keys_owner
  ON developer_api_keys(user_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS developer_usage_daily (
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  service TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (user_id, project_id, service, usage_date),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES developer_projects(project_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_developer_usage_user_date
  ON developer_usage_daily(user_id, usage_date DESC);

CREATE TABLE IF NOT EXISTS developer_subscriptions (
  subscription_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL CHECK (plan_id IN ('free', 'starter', 'plus', 'pro', 'business', 'enterprise')),
  status TEXT NOT NULL CHECK (status IN ('active', 'pending', 'cancelled', 'expired')),
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  payment_reference TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_developer_subscriptions_user_status
  ON developer_subscriptions(user_id, status, ends_at);
