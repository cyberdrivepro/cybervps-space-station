/**
 * CYBERVPS SPACE STATION - Secure Secret & Pairing Key Provisioning
 * Generates cryptographically random secrets on first boot (0600 file),
 * never falling back to hardcoded public repository defaults.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const KNOWN_INSECURE_DEFAULTS = new Set([
  'cybervps_pair_station_2026',
  'test_pair_key_123'
]);

const _printedFiles = new Set();

function getSecretBaseDir() {
  return process.env.CYBERVPS_DATA_DIR || path.join(os.homedir(), '.cybervps');
}

function getPairingKeyFilePath() {
  if (process.env.CYBERVPS_PAIRING_KEY_FILE) {
    return process.env.CYBERVPS_PAIRING_KEY_FILE;
  }
  return path.join(getSecretBaseDir(), '.pairing.key');
}

function getEnrollmentTokenFilePath() {
  if (process.env.CYBERVPS_ENROLLMENT_TOKEN_FILE) {
    return process.env.CYBERVPS_ENROLLMENT_TOKEN_FILE;
  }
  return path.join(getSecretBaseDir(), '.enrollment.token');
}

function getAdminPasswordFilePath() {
  if (process.env.CYBERVPS_ADMIN_PASSWORD_FILE) {
    return process.env.CYBERVPS_ADMIN_PASSWORD_FILE;
  }
  return path.join(getSecretBaseDir(), '.admin.password');
}

function readOrCreateSecretFile(filePath, prefix, label) {
  try {
    if (fs.existsSync(filePath)) {
      const existing = fs.readFileSync(filePath, 'utf8').trim();
      if (existing && !KNOWN_INSECURE_DEFAULTS.has(existing)) {
        try { fs.chmodSync(filePath, 0o600); } catch (_) {}
        return existing;
      }
    }
  } catch (_) {}

  const generated = `${prefix}${crypto.randomBytes(24).toString('hex')}`;
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(filePath, generated + '\n', { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(filePath, 0o600); } catch (_) {}
    if (!_printedFiles.has(filePath)) {
      _printedFiles.add(filePath);
      console.log(`\n[SECURITY] Generated first-boot ${label} and saved to ${filePath} (mode 0600):`);
      console.log(`[SECURITY] ${label}: ${generated}\n`);
    }
  } catch (err) {
    console.warn(`[SECURITY] Failed to persist ${label} to ${filePath}: ${err.message}`);
  }
  return generated;
}

function loadOrCreatePairingKey(options = {}) {
  const explicit = options.pairingKey || process.env.PAIRING_KEY || process.env.CVPS_PAIRING_KEY;
  if (explicit && typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim();
  }
  return readOrCreateSecretFile(getPairingKeyFilePath(), 'cvps_pair_', 'PAIRING_KEY');
}

function loadOrCreateEnrollmentToken(options = {}) {
  const explicit = options.enrollmentToken || process.env.ENROLLMENT_TOKEN;
  if (explicit && typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim();
  }
  return readOrCreateSecretFile(getEnrollmentTokenFilePath(), 'cvps_enroll_', 'ENROLLMENT_TOKEN');
}

function loadOrCreateAdminPassword(options = {}) {
  const explicit = options.adminPassword || process.env.CYBERVPS_ADMIN_PASSWORD;
  if (explicit && typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim();
  }
  return readOrCreateSecretFile(getAdminPasswordFilePath(), 'cvps_adm_', 'ADMIN_PASSWORD');
}

module.exports = {
  KNOWN_INSECURE_DEFAULTS,
  getPairingKeyFilePath,
  getEnrollmentTokenFilePath,
  getAdminPasswordFilePath,
  loadOrCreatePairingKey,
  loadOrCreateEnrollmentToken,
  loadOrCreateAdminPassword
};
