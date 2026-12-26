-- ============================================================================
-- CyberVPS Space Station - Windows Agent Platform Extensions (004)
-- Supports: Device Groups/Tags, Automation Jobs/Runs, Host Backups,
-- Registry Snapshots, Windows Update History, Alert Rules & Fleet Alerts.
-- ============================================================================

CREATE TABLE IF NOT EXISTS device_groups (
    id VARCHAR(128) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    policy_json TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS device_tags (
    machine_id VARCHAR(128) NOT NULL,
    tag VARCHAR(128) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (machine_id, tag)
);

CREATE TABLE IF NOT EXISTS automation_jobs (
    id VARCHAR(128) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    machine_id VARCHAR(128),
    group_id VARCHAR(128),
    job_type VARCHAR(64) NOT NULL,
    schedule_cron VARCHAR(128),
    payload_json TEXT NOT NULL,
    timeout_sec INTEGER DEFAULT 60,
    enabled BOOLEAN DEFAULT 1,
    created_by VARCHAR(128) DEFAULT 'admin',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS automation_runs (
    id VARCHAR(128) PRIMARY KEY,
    job_id VARCHAR(128) NOT NULL,
    machine_id VARCHAR(128),
    status VARCHAR(32) NOT NULL,
    exit_code INTEGER,
    output_summary TEXT,
    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS host_backups (
    id VARCHAR(128) PRIMARY KEY,
    machine_id VARCHAR(128) NOT NULL,
    name VARCHAR(255) NOT NULL,
    paths_json TEXT NOT NULL,
    archive_path VARCHAR(1024),
    size_bytes BIGINT DEFAULT 0,
    sha256 VARCHAR(128),
    status VARCHAR(32) DEFAULT 'completed',
    created_by VARCHAR(128) DEFAULT 'admin',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS registry_snapshots (
    id VARCHAR(128) PRIMARY KEY,
    machine_id VARCHAR(128) NOT NULL,
    key_path VARCHAR(1024) NOT NULL,
    snapshot_json TEXT NOT NULL,
    reason VARCHAR(255),
    created_by VARCHAR(128) DEFAULT 'admin',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS alert_rules (
    id VARCHAR(128) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    metric VARCHAR(64) NOT NULL,
    threshold DOUBLE PRECISION NOT NULL,
    comparison VARCHAR(16) DEFAULT 'gt',
    enabled BOOLEAN DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS platform_alerts (
    id VARCHAR(128) PRIMARY KEY,
    machine_id VARCHAR(128) NOT NULL,
    rule_id VARCHAR(128),
    severity VARCHAR(32) DEFAULT 'warning',
    message TEXT NOT NULL,
    acknowledged BOOLEAN DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_device_tags_tag ON device_tags(tag);
CREATE INDEX IF NOT EXISTS idx_automation_runs_job ON automation_runs(job_id);
CREATE INDEX IF NOT EXISTS idx_host_backups_machine ON host_backups(machine_id);
CREATE INDEX IF NOT EXISTS idx_platform_alerts_machine ON platform_alerts(machine_id);
