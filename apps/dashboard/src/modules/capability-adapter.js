/**
 * CYBERVPS 3.0 — CROSS-PLATFORM DEVICE CAPABILITY ADAPTER
 * Normalizes Windows, Linux, and Unknown devices honestly without faking OS support.
 */
(function () {
  function detectPlatform(m) {
    const raw = String((m && (m.os_full_version || m.os || m.platform)) || '').toLowerCase();
    if (raw.includes('win')) return 'windows';
    if (raw.includes('linux') || raw.includes('ubuntu') || raw.includes('debian') || raw.includes('centos') || raw.includes('fedora') || raw.includes('alpine') || raw.includes('arch') || raw.includes('android') || raw.includes('termux')) {
      return 'linux';
    }
    return 'unknown';
  }

  function isDeviceStale(m) {
    if (!m || m.status !== 'online') return true;
    if (!m.last_seen) return false;
    const ms = Date.parse(m.last_seen);
    if (!Number.isFinite(ms)) return false;
    return (Date.now() - ms) > 90000;
  }

  function formatFreshness(lastSeen) {
    if (!lastSeen) return 'Never seen';
    const ms = Date.parse(lastSeen);
    if (!Number.isFinite(ms)) return String(lastSeen);
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 5) return 'Just now';
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    return `${Math.floor(sec / 3600)}h ago`;
  }

  function normalizeDevice(m) {
    if (!m) return null;
    const platform = detectPlatform(m);
    const reported = (m.capabilities && typeof m.capabilities === 'object') ? m.capabilities : {};
    const isWin = platform === 'windows';
    const isLinux = platform === 'linux';

    const capabilities = {
      remote_desktop: reported.remote_desktop !== undefined ? Boolean(reported.remote_desktop) : (isWin || Boolean(reported.vnc || reported.gui)),
      terminal: reported.terminal !== undefined ? Boolean(reported.terminal) : (platform !== 'unknown'),
      ssh: reported.ssh !== undefined ? Boolean(reported.ssh) : (platform !== 'unknown'),
      file_manager: reported.file_manager !== undefined ? Boolean(reported.file_manager) : (platform !== 'unknown'),
      process_manager: reported.process_manager !== undefined ? Boolean(reported.process_manager) : (platform !== 'unknown'),
      service_manager: reported.service_manager !== undefined ? Boolean(reported.service_manager) : (platform !== 'unknown'),
      application_manager: reported.application_manager !== undefined ? Boolean(reported.application_manager) : (platform !== 'unknown'),
      monitoring: reported.monitoring !== undefined ? Boolean(reported.monitoring) : (platform !== 'unknown'),
      hardware_monitoring: reported.hardware_monitoring !== undefined ? Boolean(reported.hardware_monitoring) : (platform !== 'unknown'),
      network_manager: reported.network_manager !== undefined ? Boolean(reported.network_manager) : (platform !== 'unknown'),
      firewall_manager: reported.firewall_manager !== undefined ? Boolean(reported.firewall_manager) : (isWin || Boolean(reported.ufw || reported.iptables)),
      event_logs: reported.event_logs !== undefined ? Boolean(reported.event_logs) : (platform !== 'unknown'),
      registry: isWin,
      backup: reported.backup !== undefined ? Boolean(reported.backup) : (platform !== 'unknown'),
      automation: reported.automation !== undefined ? Boolean(reported.automation) : (platform !== 'unknown'),
      updates: reported.updates !== undefined ? Boolean(reported.updates) : (platform !== 'unknown'),
      resilience: reported.resilience !== undefined ? Boolean(reported.resilience) : (platform !== 'unknown')
    };

    const cpu = m.telemetry?.cpu_percent ?? m.telemetry?.cpu_pct ?? m.cpu_usage ?? null;
    let ram = m.telemetry?.memory_percent ?? m.telemetry?.ram_pct ?? null;
    if (ram === null && m.memory_used_bytes && m.memory_total_bytes > 0) {
      ram = Math.round((m.memory_used_bytes / m.memory_total_bytes) * 100);
    }

    return {
      id: m.id,
      hostname: m.friendly_name || m.hostname || m.id,
      platform,
      distribution: m.os_full_version || m.os || 'Unknown',
      arch: m.arch || 'unknown',
      agent_version: m.agent_version || '2.x',
      install_scope: m.install_scope === 'admin' || m.install_scope === 'machine' || m.is_elevated ? 'Administrator Managed' : 'Standard User',
      status: m.status || 'offline',
      stale: isDeviceStale(m),
      freshness: formatFreshness(m.last_seen),
      virtual_ip: m.virtual_ip || null,
      cpu_pct: cpu,
      ram_pct: ram,
      capabilities,
      raw: m
    };
  }

  window.CyberCapabilities = {
    detectPlatform,
    isDeviceStale,
    formatFreshness,
    normalizeDevice
  };
})();
