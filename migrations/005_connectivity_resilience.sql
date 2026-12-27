-- Migration 005: Universal Connectivity, SSH Center, 4-Path Resilience, Persistent Jobs & AI Copilot (Phases 12-13)

CREATE TABLE IF NOT EXISTS ssh_profiles (
  id TEXT PRIMARY KEY,
  machine_id TEXT,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL DEFAULT 'root',
  auth_type TEXT NOT NULL DEFAULT 'key',
  key_fingerprint TEXT,
  jump_host TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ssh_known_hosts (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  algorithm TEXT,
  fingerprint_sha256 TEXT NOT NULL,
  trusted INTEGER NOT NULL DEFAULT 1,
  first_seen TEXT NOT NULL,
  last_verified TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS persistent_jobs (
  id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  job_type TEXT NOT NULL,
  engine TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued',
  pid INTEGER,
  session_id TEXT,
  expires_at TEXT NOT NULL,
  exit_code INTEGER,
  output_tail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connection_routes (
  machine_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  route_type TEXT NOT NULL,
  endpoint TEXT,
  priority INTEGER NOT NULL DEFAULT 10,
  latency_ms REAL,
  packet_loss_pct REAL DEFAULT 0,
  healthy INTEGER NOT NULL DEFAULT 1,
  last_probe_at TEXT,
  PRIMARY KEY (machine_id, route_id)
);

CREATE TABLE IF NOT EXISTS tamper_and_uninstall_events (
  id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  details_json TEXT,
  operator TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_copilot_reports (
  id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  intent TEXT,
  report_json TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
