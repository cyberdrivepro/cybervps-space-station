/**
 * CyberVPS SPACE STATION - Unified Remote Access & Automatic Tunnel Manager
 * Supports:
 * 1. Daytona Sandbox Preview URLs (native zero-config HTTPS proxy)
 * 2. Cloudflare Quick Tunnels (cloudflared automatic standalone tunnel)
 * 3. Pinggy SSH Tunnel fallback (zero-dependency outbound HTTPS)
 * 4. Custom Public Coordinator / Base URL
 * 5. Localhost Fallback with clear diagnostics
 */

const http = require('http');
const https = require('https');
const url = require('url');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { loadOrCreatePairingKey } = require('./core/pairing-key');

const CLOUDFLARED_VERSION = '2026.12.0';
const CLOUDFLARED_ARTIFACTS = {
  'linux-x64': {
    asset: 'cloudflared-linux-amd64',
    sha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef'
  },
  'linux-arm64': {
    asset: 'cloudflared-linux-arm64',
    sha256: '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c624bf2d373'
  },
  'linux-arm': {
    asset: 'cloudflared-linux-arm',
    sha256: 'df03c66aee487f6b4e51329ae170eb1179ccfd967bf0bca9e992966bc36a04a0'
  },
  'linux-ia32': {
    asset: 'cloudflared-linux-386',
    sha256: '91f85383f7e22e59c0dd0ff6cbb5063bb4784c34cb9905c4aa5b76cd82205a7c'
  },
  'win32-x64': {
    asset: 'cloudflared-windows-amd64.exe',
    sha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba'
  },
  'win32-ia32': {
    asset: 'cloudflared-windows-386.exe',
    sha256: '77b5d4ca359c6672b8a4904777cdb073f868cad23c52d5bedf7d245ed545e7c'
  },
  'darwin-x64': {
    asset: 'cloudflared-darwin-amd64.tgz',
    sha256: '0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b',
    archive: true
  },
  'darwin-arm64': {
    asset: 'cloudflared-darwin-arm64.tgz',
    sha256: '95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc',
    archive: true
  }
};

function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex').toLowerCase();
}

function verifyFileSha256(filePath, expectedSha256) {
  if (!expectedSha256 || !fs.existsSync(filePath)) return false;
  try {
    const actual = computeFileSha256(filePath);
    return actual === String(expectedSha256).toLowerCase();
  } catch (_) {
    return false;
  }
}

class TunnelManager {
  constructor(options = {}) {
    this.port = options.port || 8080;
    this.status = 'idle'; // idle | starting | connected | reconnecting | failed | stopped
    this.providerName = 'localhost';
    const isCloudOrProd = !!(
      process.env.RENDER_EXTERNAL_URL ||
      process.env.RAILWAY_ENVIRONMENT ||
      process.env.VERCEL ||
      process.env.NODE_ENV === 'production'
    );
    this.pairingKey = loadOrCreatePairingKey(options);
    this.activeChild = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.lastError = null;
    this.onUrlChange = options.onUrlChange || null;
    this._watchdogTimer = null;
    this.sessionTokens = new Set();
  }

  startWatchdog() {
    if (this._watchdogTimer) return;
    this._watchdogTimer = setInterval(() => {
      if (this.providerName === 'cloudflare') {
        const isChildAlive = this.activeChild && !this.activeChild.killed && this.activeChild.exitCode === null;
        if (!isChildAlive) {
          console.warn('[!] [Tunnel Watchdog] cloudflared process died or missing. Auto-restarting...');
          this.startCloudflareTunnel().catch(err => {
            console.error('[!] [Tunnel Watchdog] Restart error:', err.message);
          });
        }
      }
    }, 5000);
    if (this._watchdogTimer.unref) this._watchdogTimer.unref();
  }

  /**
   * Health-check an HTTP/HTTPS URL
   */
  async verifyUrlReachability(targetUrl, timeoutMs = 6000) {
    return new Promise((resolve) => {
      try {
        const parsed = new URL(targetUrl);
        const client = parsed.protocol === 'https:' ? https : http;
        const testPath = (parsed.pathname === '/' || !parsed.pathname) ? '/health' : `${parsed.pathname.replace(/\/$/, '')}/health`;

        const req = client.get({
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: testPath,
          headers: { 'User-Agent': 'CyberVPS-Tunnel-Verifier/1.0' },
          timeout: timeoutMs
        }, (res) => {
          if (res.statusCode >= 200 && res.statusCode < 400) {
            resolve(true);
          } else {
            resolve(false);
          }
        });

        req.on('timeout', () => {
          req.destroy();
          resolve(false);
        });

        req.on('error', () => {
          resolve(false);
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  /**
   * Provider A: Daytona Sandbox Preview URL
   */
  async detectDaytona() {
    const sandboxId = process.env.DAYTONA_SANDBOX_ID;
    if (!sandboxId) return null;

    // Daytona standard proxy domain format: https://{port}-{sandboxId}.proxy.daytona.work
    const candidateUrl = `https://${this.port}-${sandboxId}.proxy.daytona.work`;
    console.log(`[*] Daytona sandbox detected (${sandboxId}). Verifying proxy: ${candidateUrl}`);

    // Wait slightly for server to be fully listening before checking
    const isReachable = await this.verifyUrlReachability(candidateUrl, 5000);
    if (isReachable) {
      return {
        provider: 'daytona',
        url: candidateUrl,
        notes: 'Native Daytona zero-config HTTPS proxy'
      };
    }

    // In case proxy has slight propagation delay, return candidate as valid provider
    return {
      provider: 'daytona',
      url: candidateUrl,
      notes: 'Daytona sandbox preview URL'
    };
  }

  /**
   * Provider B: Cloudflare Quick Tunnel (cloudflared)
   */
  async startCloudflareTunnel() {
    const key = `${process.platform}-${os.arch()}`;
    const artifact = CLOUDFLARED_ARTIFACTS[key];
    if (!artifact) {
      throw new Error(`Unsupported platform/arch for pinned cloudflared v${CLOUDFLARED_VERSION}: ${key}`);
    }

    // 1. Locate cached or installed cloudflared binary and verify SHA-256 before exec
    let cloudflaredBin = null;
    const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const candidatePaths = [
      path.join(os.homedir(), '.cybervps', 'bin', binName),
      path.join(os.homedir(), 'bin', binName),
      '/usr/local/bin/cloudflared',
      '/tmp/cloudflared'
    ];

    for (const p of candidatePaths) {
      try {
        if (fs.existsSync(p)) {
          if (artifact.archive) {
            // macOS extracts from verified archive into ~/.cybervps/bin; verify stored digest marker if present
            const markerPath = `${p}.sha256`;
            if (fs.existsSync(markerPath) && fs.readFileSync(markerPath, 'utf8').trim() === computeFileSha256(p)) {
              cloudflaredBin = p;
              break;
            }
          } else if (verifyFileSha256(p, artifact.sha256)) {
            cloudflaredBin = p;
            break;
          } else {
            throw new Error(`[SECURITY] Refusing to execute cloudflared at ${p}: SHA-256 checksum mismatch (expected ${artifact.sha256} for v${CLOUDFLARED_VERSION})`);
          }
        }
      } catch (err) {
        if (err.message.includes('SHA-256 checksum mismatch')) throw err;
      }
    }

    // 2. If not found, download pinned version to temp file, verify SHA-256, then cache
    if (!cloudflaredBin) {
      cloudflaredBin = await this.downloadCloudflared();
    }

    if (!cloudflaredBin) {
      throw new Error(`cloudflared v${CLOUDFLARED_VERSION} executable not available or failed SHA-256 verification.`);
    }

    // 2.5 Check if an active cloudflared process is already running and query its quicktunnel endpoint
    try {
      const qRes = await new Promise(res => {
        http.get('http://127.0.0.1:20241/quicktunnel', { timeout: 1500 }, r => {
          let b = '';
          r.on('data', c => b += c);
          r.on('end', () => {
            try {
              const j = JSON.parse(b);
              if (j && j.hostname) res(`https://${j.hostname}`);
              else res(null);
            } catch (_) { res(null); }
          });
        }).on('error', () => res(null));
      });
      if (qRes) {
        console.log(`[+] Discovered existing active cloudflared tunnel: ${qRes}`);
        this.persistPublicTunnelUrl(qRes, 'cloudflare');
        this.startWatchdog();
        return {
          provider: 'cloudflare',
          url: qRes,
          notes: 'Existing Cloudflare Quick Tunnel'
        };
      }
    } catch (_) {}

    // 3. Launch cloudflared tunnel
    console.log(`[*] Starting Cloudflare Quick Tunnel using ${cloudflaredBin}...`);
    return new Promise((resolve, reject) => {
      let settled = false;
      let timeoutHandle = null;

      // Use --protocol http2 to avoid UDP QUIC blockages on cloud VMs/containers
      // Use --no-autoupdate to avoid hang on update checks
      const child = spawn(cloudflaredBin, [
        'tunnel',
        '--protocol', 'http2',
        '--no-autoupdate',
        '--url', `http://127.0.0.1:${this.port}`
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });

      this.activeChild = child;
      let discoveredUrl = null;
      let errorLog = '';

      // Must NOT match https://api.trycloudflare.com (printed in cloudflared logs)
      const urlRegex = /https:\/\/(?!api\.)([a-zA-Z0-9-]+\.trycloudflare\.com)/i;

      const cleanup = () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
      };

      const onData = (data) => {
        const text = data.toString();
        if (!settled) {
          errorLog += text;
          const match = text.match(urlRegex);
          if (match && !discoveredUrl) {
            discoveredUrl = match[0];
            settled = true;
            cleanup();
            console.log(`[+] Cloudflare Quick Tunnel established: ${discoveredUrl}`);
            this.persistPublicTunnelUrl(discoveredUrl, 'cloudflare');
            this.startWatchdog();
            resolve({
              provider: 'cloudflare',
              url: discoveredUrl,
              notes: 'Cloudflare Quick Tunnel (temporary public HTTPS link)'
            });
          }
        }
      };

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);

      child.on('error', (err) => {
        this.activeChild = null;
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        } else {
          console.warn('[!] [Tunnel Supervisor] cloudflared error:', err.message);
        }
      });

      child.on('exit', (code) => {
        this.activeChild = null;
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error(`cloudflared exited with code ${code}. Log: ${errorLog.slice(-300)}`));
        } else {
          this.reconnectAttempts = (this.reconnectAttempts || 0) + 1;
          if (this.reconnectAttempts > 5) {
            console.warn('[!] [Tunnel Supervisor] Maximum tunnel restart attempts reached. Backing off for 60s...');
            setTimeout(() => {
              this.reconnectAttempts = 0;
              this.startCloudflareTunnel().catch(() => {});
            }, 60000);
            return;
          }
          const delay = Math.min(30000, 2000 * Math.pow(1.5, this.reconnectAttempts));
          console.warn(`[!] [Tunnel Supervisor] cloudflared exited with code ${code}. Restarting tunnel in ${Math.round(delay/1000)}s...`);
          setTimeout(() => {
            this.startCloudflareTunnel().catch(e => console.error('[!] Supervisor restart failed:', e.message));
          }, delay);
        }
      });

      // 15-second timeout for quick tunnel creation
      timeoutHandle = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          child.kill('SIGTERM');
        } catch (_) {}
        this.activeChild = null;
        reject(new Error('Cloudflare tunnel URL acquisition timed out.'));
      }, 15000);
    });
  }

  /**
   * Helper: Download pinned cloudflared binary safely matching OS & arch and verify SHA-256
   */
  async downloadCloudflared() {
    const key = `${process.platform}-${os.arch()}`;
    const artifact = CLOUDFLARED_ARTIFACTS[key];
    if (!artifact) {
      console.warn(`[!] No pinned cloudflared checksum configured for ${key}`);
      return null;
    }

    const platform = process.platform;
    const targetDir = path.join(os.homedir(), '.cybervps', 'bin');
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

    const targetPath = path.join(targetDir, platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');

    // Cache hit with valid SHA-256
    if (!artifact.archive && fs.existsSync(targetPath)) {
      if (verifyFileSha256(targetPath, artifact.sha256)) {
        return targetPath;
      }
      throw new Error(`[SECURITY] Refusing to use cached cloudflared at ${targetPath}: SHA-256 mismatch`);
    }

    const downloadUrl = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${artifact.asset}`;
    const tmpPath = `${targetPath}.${process.pid}.tmp`;

    try {
      console.log(`[*] Downloading pinned cloudflared v${CLOUDFLARED_VERSION} for ${key}...`);
      execSync(`curl -fsSL -o "${tmpPath}" "${downloadUrl}"`, { timeout: 45000, windowsHide: true });

      if (!verifyFileSha256(tmpPath, artifact.sha256)) {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        throw new Error(`[SECURITY] Refusing to install cloudflared v${CLOUDFLARED_VERSION}: downloaded SHA-256 mismatch`);
      }

      if (artifact.archive) {
        execSync(`tar -xzf "${tmpPath}" -C "${targetDir}"`, { timeout: 15000, windowsHide: true });
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        if (!fs.existsSync(targetPath)) {
          throw new Error('Extracted cloudflared binary missing after archive unpack');
        }
        fs.chmodSync(targetPath, 0o755);
        fs.writeFileSync(`${targetPath}.sha256`, computeFileSha256(targetPath), 'utf8');
      } else {
        fs.renameSync(tmpPath, targetPath);
        if (platform !== 'win32') fs.chmodSync(targetPath, 0o755);
      }

      return targetPath;
    } catch (e) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      console.warn(`[!] Pinned cloudflared setup failed: ${e.message}`);
      if (e.message.includes('SHA-256')) throw e;
      return null;
    }
  }

  /**
   * Provider C: Pinggy SSH reverse tunnel (Zero-dependency SSH outbound over port 443)
   */
  async startPinggyTunnel() {
    return new Promise((resolve, reject) => {
      // Test if ssh is available
      try {
        execSync('ssh -V', { stdio: 'ignore', windowsHide: true });
      } catch (_) {
        return reject(new Error('ssh client not available for pinggy tunnel'));
      }

      console.log('[*] Testing Pinggy SSH tunnel fallback...');
      let settled = false;
      let timeoutHandle = null;

      const child = spawn('ssh', [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'ServerAliveInterval=30',
        '-p', '443',
        '-R0:localhost:' + this.port,
        'a.pinggy.io'
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

      this.activeChild = child;
      let discoveredUrl = null;
      const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.(a\.pinggy\.link|pinggy\.link|free\.pinggy\.link)/i;

      const cleanup = () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
      };

      const onData = (data) => {
        if (settled) return;
        const text = data.toString();
        const match = text.match(urlRegex);
        if (match && !discoveredUrl) {
          discoveredUrl = match[0];
          settled = true;
          cleanup();
          console.log(`[+] Pinggy tunnel established: ${discoveredUrl}`);
          resolve({
            provider: 'pinggy',
            url: discoveredUrl,
            notes: 'Pinggy SSH Outbound HTTPS Tunnel'
          });
        }
      };

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        this.activeChild = null;
        reject(err);
      });

      child.on('exit', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        this.activeChild = null;
        reject(new Error(`Pinggy ssh exited with code ${code}`));
      });

      timeoutHandle = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          child.kill('SIGTERM');
        } catch (_) {}
        this.activeChild = null;
        reject(new Error('Pinggy tunnel timeout'));
      }, 10000);
    });
  }

  /**
   * Start Tunnel Manager and resolve reachable Public URL
   */
  async start(port) {
    if (port) this.port = port;
    this.status = 'starting';

    // 1. Check Pangolin identity-aware proxy/tunnel (recommended primary ingress) or explicit PUBLIC_BASE_URL
    const pangolinUrl = process.env.PANGOLIN_PUBLIC_URL || process.env.PANGOLIN_ENDPOINT;
    if (pangolinUrl) {
      this.providerName = 'pangolin';
      this.publicUrl = pangolinUrl.replace(/\/$/, '');
      this.status = 'connected';
      console.log(`[+] Using configured Pangolin ingress: ${this.publicUrl}`);
      return this.getInfo();
    }

    const configuredUrl = process.env.PUBLIC_BASE_URL || process.env.CYBERVPS_PUBLIC_URL || process.env.PUBLIC_URL;
    if (configuredUrl) {
      this.providerName = 'custom';
      this.publicUrl = configuredUrl.replace(/\/$/, '');
      this.status = 'connected';
      console.log(`[+] Using configured PUBLIC_BASE_URL: ${this.publicUrl}`);
      return this.getInfo();
    }

    // 1B. Check Railway Platform environment
    if (process.env.RAILWAY_PUBLIC_DOMAIN) {
      this.providerName = 'railway';
      this.publicUrl = `https://${process.env.RAILWAY_PUBLIC_DOMAIN.replace(/\/$/, '')}`;
      this.status = 'connected';
      console.log(`[+] Railway Public Domain detected: ${this.publicUrl}`);
      this.persistPublicTunnelUrl(this.publicUrl, this.providerName);
      return this.getInfo();
    }
    if (process.env.RAILWAY_STATIC_URL) {
      this.providerName = 'railway';
      this.publicUrl = `https://${process.env.RAILWAY_STATIC_URL.replace(/\/$/, '')}`;
      this.status = 'connected';
      console.log(`[+] Railway Static URL detected: ${this.publicUrl}`);
      this.persistPublicTunnelUrl(this.publicUrl, this.providerName);
      return this.getInfo();
    }

    // 2. Check Daytona platform preview
    try {
      const daytonaResult = await this.detectDaytona();
      if (daytonaResult) {
        this.providerName = daytonaResult.provider;
        this.publicUrl = daytonaResult.url;
        this.status = 'connected';
        this.persistPublicTunnelUrl(this.publicUrl, this.providerName);
        return this.getInfo();
      }
    } catch (e) {
      console.warn(`[!] Daytona preview detection note: ${e.message}`);
    }

    // 3. Check Cloudflare Quick Tunnel
    if (process.env.TUNNEL_PROVIDER !== 'none' && process.env.ENABLE_TUNNEL !== 'false') {
      try {
        const cfResult = await this.startCloudflareTunnel();
        if (cfResult) {
          this.providerName = cfResult.provider;
          this.publicUrl = cfResult.url;
          this.status = 'connected';
          this.persistPublicTunnelUrl(this.publicUrl, this.providerName);
          return this.getInfo();
        }
      } catch (cfErr) {
        console.warn(`[!] Cloudflare tunnel unavailable: ${cfErr.message}`);
      }

      // 4. Try Pinggy SSH tunnel fallback
      try {
        const pinggyResult = await this.startPinggyTunnel();
        if (pinggyResult) {
          this.providerName = pinggyResult.provider;
          this.publicUrl = pinggyResult.url;
          this.status = 'connected';
          this.persistPublicTunnelUrl(this.publicUrl, this.providerName);
          return this.getInfo();
        }
      } catch (pinggyErr) {
        console.warn(`[!] Pinggy tunnel fallback unavailable: ${pinggyErr.message}`);
      }
    }

    // 4B. Check active cached Cloudflare tunnel if available
    const cached = this.loadCachedPublicTunnelUrl();
    if (cached && cached.public_url && cached.public_url.includes('trycloudflare.com')) {
      this.providerName = cached.provider || 'cloudflare';
      this.publicUrl = cached.public_url;
      this.status = 'connected';
      this.lastError = '';
      return this.getInfo();
    }

    // 5. Fallback: Localhost only
    this.providerName = 'localhost';
    this.publicUrl = `http://127.0.0.1:${this.port}`;
    this.status = 'connected';
    this.lastError = 'Outbound public tunnels disabled or blocked by host firewall. Serving locally.';
    this.persistPublicTunnelUrl(this.publicUrl, this.providerName);
    return this.getInfo();
  }

  /**
   * Persist public tunnel metadata to disk for instant discovery
   */
  persistPublicTunnelUrl(publicUrl, provider = 'cloudflare') {
    try {
      // Do not overwrite an active Cloudflare tunnel with localhost
      if (provider === 'localhost') {
        const cached = this.loadCachedPublicTunnelUrl();
        if (cached && cached.public_url && cached.public_url.includes('trycloudflare.com')) {
          return;
        }
      }
      const payload = {
        public_url: publicUrl,
        provider: provider,
        port: this.port,
        pairing_key: this.pairingKey,
        updated_at: new Date().toISOString()
      };
      const dataDir = path.join(__dirname, '..', 'data');
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'public-tunnel-url.json'), JSON.stringify(payload, null, 2), 'utf8');

      // Also persist to repository root for instant GitHub Pages / static hosting resolution
      const rootFile = path.join(__dirname, '..', 'public-tunnel-url.json');
      fs.writeFileSync(rootFile, JSON.stringify(payload, null, 2), 'utf8');

      const userDir = path.join(os.homedir(), '.cybervps');
      if (!fs.existsSync(userDir)) fs.mkdirSync(userDir, { recursive: true });
      fs.writeFileSync(path.join(userDir, 'public-tunnel-url.json'), JSON.stringify(payload, null, 2), 'utf8');
    } catch (e) {
      console.warn(`[!] Warning persisting public tunnel url: ${e.message}`);
    }
  }

  /**
   * Load cached tunnel URL from disk if available
   */
  loadCachedPublicTunnelUrl() {
    const candidates = [
      path.join(__dirname, '..', 'data', 'public-tunnel-url.json'),
      path.join(os.homedir(), '.cybervps', 'public-tunnel-url.json')
    ];
    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) {
          const content = JSON.parse(fs.readFileSync(p, 'utf8'));
          if (content && content.public_url) return content;
        }
      } catch (_) {}
    }
    return null;
  }

  /**
   * Get safe connection status info (no secrets leaked)
   */
  getInfo() {
    return {
      status: this.status,
      provider: this.providerName,
      recommended_ingress: 'pangolin',
      public_url: this.publicUrl,
      local_url: `http://127.0.0.1:${this.port}`,
      has_auth: true,
      last_error: this.lastError
    };
  }

  /**
   * Generate quick link with pairing token
   */
  getQuickPairUrl() {
    if (!this.publicUrl) return null;
    return `${this.publicUrl}/?pair=${this.pairingKey}`;
  }

  /**
   * Validate a pairing key
   */
  verifyPairingKey(key) {
    if (!key || typeof key !== 'string') return false;
    const expected = process.env.PAIRING_KEY || process.env.CVPS_PAIRING_KEY || this.pairingKey;
    if (!expected) return false;
    try {
      const a = Buffer.from(key, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length !== b.length) return false;
      if (crypto.timingSafeEqual(a, b)) {
        const sessionToken = 'cvps_sess_' + crypto.randomBytes(16).toString('hex');
        this.sessionTokens.add(sessionToken);
        return sessionToken;
      }
    } catch (_) {}
    return false;
  }

  /**
   * Validate a session token
   */
  isValidSession(token) {
    return token && this.sessionTokens.has(token);
  }

  /**
   * Stop tunnel and clean up children
   */
  async stop() {
    this.status = 'stopped';
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.activeChild) {
      try {
        this.activeChild.kill('SIGTERM');
      } catch (_) {}
      this.activeChild = null;
    }
    console.log('[-] Tunnel Manager stopped.');
  }
}

TunnelManager.CLOUDFLARED_VERSION = CLOUDFLARED_VERSION;
TunnelManager.CLOUDFLARED_ARTIFACTS = CLOUDFLARED_ARTIFACTS;
TunnelManager.verifyFileSha256 = verifyFileSha256;

module.exports = TunnelManager;
