-- CyberVPS Migration 006: One-Click Installer Lifecycle, Activation Codes & Background Modules

CREATE TABLE IF NOT EXISTS enrollment_codes (
  code TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'default',
  device_group TEXT NOT NULL DEFAULT 'default',
  scope_policy TEXT NOT NULL DEFAULT 'auto',
  feature_profile TEXT NOT NULL DEFAULT 'standard_plus_support',
  created_by TEXT NOT NULL DEFAULT 'admin',
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  used_by_machine_id TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS installer_installations (
  install_job_id TEXT PRIMARY KEY,
  machine_id TEXT,
  scope TEXT NOT NULL DEFAULT 'user',
  state TEXT NOT NULL DEFAULT 'INITIALIZED',
  enrollment_method TEXT NOT NULL DEFAULT 'code',
  org_id TEXT NOT NULL DEFAULT 'default',
  device_group TEXT NOT NULL DEFAULT 'default',
  os_info TEXT,
  arch TEXT,
  installer_version TEXT,
  timing_metrics_json TEXT,
  modules_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS background_module_states (
  machine_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sha256 TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (machine_id, module_id)
);
