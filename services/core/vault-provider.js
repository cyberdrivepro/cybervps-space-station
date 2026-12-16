/**
 * CYBERVPS SPACE STATION - Vault Encryption Provider (SOPS + age or AES-256-GCM)
 * Keeps /api/v1/vault/* surface identical while supporting SOPS + age at-rest encryption
 * when sops/age binaries & SOPS_AGE_RECIPIENTS are configured, plus 0600 master-key rotation.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { loadOrCreatePairingKey } = require('./pairing-key');

function getVaultMasterKeyPath() {
  if (process.env.CYBERVPS_VAULT_KEY_FILE) {
    return process.env.CYBERVPS_VAULT_KEY_FILE;
  }
  const baseDir = process.env.CYBERVPS_DATA_DIR || path.join(os.homedir(), '.cybervps');
  return path.join(baseDir, '.vault.master.key');
}

class VaultProvider {
  constructor(options = {}) {
    this.keyVersion = options.keyVersion || 1;
    this.sopsBin = options.sopsBin || process.env.CVPS_SOPS_BIN || 'sops';
    this.ageRecipients = options.ageRecipients || process.env.SOPS_AGE_RECIPIENTS || '';
    this.ageKeyFile = options.ageKeyFile || process.env.SOPS_AGE_KEY_FILE || '';
    this._sopsAvailable = null;
  }

  isSopsEnabled() {
    if (process.env.CVPS_VAULT_BACKEND === 'aes_256_gcm') return false;
    if (!this.ageRecipients) return false;
    if (this._sopsAvailable !== null) return this._sopsAvailable;
    try {
      execFileSync(this.sopsBin, ['--version'], { stdio: 'ignore', timeout: 2000, windowsHide: true });
      this._sopsAvailable = true;
    } catch (_) {
      this._sopsAvailable = false;
    }
    return this._sopsAvailable;
  }

  getActiveMasterSecret() {
    if (process.env.ADMIN_SECRET && process.env.ADMIN_SECRET.trim()) {
      return process.env.ADMIN_SECRET.trim();
    }
    if (process.env.CYBERVPS_VAULT_KEY && process.env.CYBERVPS_VAULT_KEY.trim()) {
      return process.env.CYBERVPS_VAULT_KEY.trim();
    }
    const keyFile = getVaultMasterKeyPath();
    try {
      if (fs.existsSync(keyFile)) {
        const existing = fs.readFileSync(keyFile, 'utf8').trim();
        if (existing && existing !== 'cvps_default_vault_key') {
          return existing;
        }
      }
    } catch (_) {}

    const generated = `cvps_vault_${crypto.randomBytes(32).toString('hex')}`;
    try {
      const dir = path.dirname(keyFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(keyFile, generated + '\n', { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(keyFile, 0o600); } catch (_) {}
      return generated;
    } catch (_) {
      return loadOrCreatePairingKey();
    }
  }

  deriveAesKey(secretOverride = null) {
    const raw = secretOverride || this.getActiveMasterSecret();
    return crypto.createHash('sha256').update(raw).digest();
  }

  getBackendStatus() {
    const sopsActive = this.isSopsEnabled();
    return {
      encryption_backend: sopsActive ? 'sops_age' : 'aes_256_gcm',
      sops_binary_detected: sopsActive,
      age_recipients_configured: Boolean(this.ageRecipients),
      key_version: this.keyVersion,
      master_key_file: process.env.ADMIN_SECRET ? 'env:ADMIN_SECRET' : getVaultMasterKeyPath()
    };
  }

  encryptSecret(plainValue) {
    const plaintext = typeof plainValue === 'string' ? plainValue : JSON.stringify(plainValue);
    if (this.isSopsEnabled()) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps_sops_'));
      const tmpIn = path.join(tmpDir, 'secret.json');
      try {
        fs.writeFileSync(tmpIn, JSON.stringify({ value: plaintext }), { mode: 0o600 });
        const env = { ...process.env };
        if (this.ageKeyFile) env.SOPS_AGE_KEY_FILE = this.ageKeyFile;
        const encryptedJson = execFileSync(
          this.sopsBin,
          ['--encrypt', '--age', this.ageRecipients, '--input-type', 'json', '--output-type', 'json', tmpIn],
          { encoding: 'utf8', env, timeout: 8000, windowsHide: true }
        );
        return {
          backend: 'sops_age',
          key_version: this.keyVersion,
          sops_payload: encryptedJson,
          encrypted: Buffer.from(encryptedJson, 'utf8').toString('hex'),
          iv: '',
          tag: ''
        };
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    }

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.deriveAesKey(), iv);
    let encrypted = cipher.update(plaintext, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');
    return {
      backend: 'aes_256_gcm',
      key_version: this.keyVersion,
      encrypted,
      iv: iv.toString('hex'),
      tag
    };
  }

  decryptSecret(item, secretOverride = null) {
    if (!item) return null;
    if (item.backend === 'sops_age' && item.sops_payload) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps_sops_dec_'));
      const tmpEnc = path.join(tmpDir, 'secret.enc.json');
      try {
        fs.writeFileSync(tmpEnc, item.sops_payload, { mode: 0o600 });
        const env = { ...process.env };
        if (this.ageKeyFile) env.SOPS_AGE_KEY_FILE = this.ageKeyFile;
        const decOut = execFileSync(
          this.sopsBin,
          ['--decrypt', '--input-type', 'json', '--output-type', 'json', tmpEnc],
          { encoding: 'utf8', env, timeout: 8000, windowsHide: true }
        );
        const parsed = JSON.parse(decOut);
        return parsed.value;
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    }

    const aesKey = this.deriveAesKey(secretOverride);
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(item.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(item.tag, 'hex'));
    return decipher.update(item.encrypted, 'hex', 'utf8') + decipher.final('utf8');
  }

  rotateAllSecrets(secretMap, nextSecret = null) {
    const oldSecret = this.getActiveMasterSecret();
    const rotatedSecret = (nextSecret && String(nextSecret).trim()) || `cvps_vault_${crypto.randomBytes(32).toString('hex')}`;
    const plaintextEntries = [];

    for (const [k, item] of secretMap.entries()) {
      const plain = this.decryptSecret(item, oldSecret);
      plaintextEntries.push([k, item, plain]);
    }

    if (process.env.ADMIN_SECRET) {
      process.env.ADMIN_SECRET = rotatedSecret;
    } else if (process.env.CYBERVPS_VAULT_KEY) {
      process.env.CYBERVPS_VAULT_KEY = rotatedSecret;
    } else {
      const keyFile = getVaultMasterKeyPath();
      const dir = path.dirname(keyFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(keyFile, rotatedSecret + '\n', { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(keyFile, 0o600); } catch (_) {}
    }

    this.keyVersion += 1;
    let reencryptedCount = 0;
    for (const [k, oldItem, plain] of plaintextEntries) {
      const sealed = this.encryptSecret(plain);
      secretMap.set(k, {
        key: k,
        ...sealed,
        tags: oldItem.tags || [],
        updated_at: new Date().toISOString()
      });
      reencryptedCount++;
    }

    return {
      rotated: true,
      key_version: this.keyVersion,
      reencrypted_count: reencryptedCount,
      backend: this.getBackendStatus().encryption_backend
    };
  }
}

module.exports = { VaultProvider, getVaultMasterKeyPath };
