#!/usr/bin/env node
/**
 * CyberVPS Space Station - Remote Desktop End-to-End Capture / Relay Benchmark
 * Measures:
 *   1. Host GDI+ / fallback capture + JPEG encode time and payload size (via universal-agent.py)
 *   2. WebSocket CVF1 binary relay round-trip latency and throughput at 1080p / 1440p / 4K JPEG payload sizes
 *   3. Effective sustained FPS over loopback vs. realistic WAN uplinks (10 / 50 / 100 Mbps)
 */

const { WebSocket, WebSocketServer } = require('ws');
const { spawnSync } = require('child_process');
const path = require('path');

function buildCvf1Packet(width, height, jpegBuf) {
  const meta = JSON.stringify({
    frame_seq: 1,
    width,
    height,
    cursor_x: Math.floor(width / 2),
    cursor_y: Math.floor(height / 2),
    cursor_visible: true,
    agent_ts: Date.now()
  });
  const metaBuf = Buffer.from(meta, 'utf8');
  const hdr = Buffer.allocUnsafe(8);
  Buffer.from('CVF1', 'ascii').copy(hdr, 0);
  hdr.writeUInt32BE(metaBuf.length, 4);
  return Buffer.concat([hdr, metaBuf, jpegBuf]);
}

async function measureHostCapture() {
  const agentPath = path.join(__dirname, '..', 'agent', 'universal-agent.py').replace(/\\/g, '/');
  const pyCode = [
    'import importlib.util, json, time',
    `spec = importlib.util.spec_from_file_location("ua", "${agentPath}")`,
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'ag = mod.CyberVPSAgent(server_url="http://127.0.0.1:8080", token="bench_tok")',
    't0 = time.perf_counter()',
    'res = ag._capture_desktop_image(quality=85, return_raw=True)',
    'dt = (time.perf_counter() - t0) * 1000.0',
    'out = {"success": bool(res.get("success")), "width": res.get("width", 0), "height": res.get("height", 0), "bytes": len(res.get("raw_bytes", b"")), "capture_encode_ms": round(dt, 2), "status": res.get("status", "ok")}',
    'print(json.dumps(out))'
  ].join('\n');

  const proc = spawnSync('python', ['-c', pyCode], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (proc.status !== 0) {
    return { success: false, error: (proc.stderr || '').trim() };
  }
  try {
    const lines = proc.stdout.trim().split(/\r?\n/);
    return JSON.parse(lines[lines.length - 1]);
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function benchmarkWsRelay(label, width, height, jpegSizeBytes, framesCount = 20) {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.on('listening', () => {
      const port = wss.address().port;
      let agentWs = null;
      let viewerWs = null;
      const samplePayload = Buffer.alloc(jpegSizeBytes, 0xAB);
      const packet = buildCvf1Packet(width, height, samplePayload);

      wss.on('connection', (ws, req) => {
        if (req.url === '/agent') {
          agentWs = ws;
        } else {
          viewerWs = ws;
        }
        ws.on('message', (data) => {
          if (ws === agentWs && viewerWs && viewerWs.readyState === WebSocket.OPEN) {
            viewerWs.send(data, { binary: true });
          }
        });
      });

      const aClient = new WebSocket(`ws://127.0.0.1:${port}/agent`);
      const vClient = new WebSocket(`ws://127.0.0.1:${port}/viewer`);
      let received = 0;
      let tStart = 0;

      vClient.on('message', () => {
        received++;
        if (received === framesCount) {
          const totalMs = Math.max(0.5, performance.now() - tStart);
          const fps = Math.round((framesCount / (totalMs / 1000)) * 10) / 10;
          const mbpsLoopback = Math.round(((packet.length * framesCount * 8) / (totalMs / 1000) / 1e6) * 10) / 10;
          const maxFpsAt10Mbps = Math.round(((10e6 / 8) / packet.length) * 10) / 10;
          const maxFpsAt50Mbps = Math.round(((50e6 / 8) / packet.length) * 10) / 10;
          aClient.close();
          vClient.close();
          wss.close(() => {
            resolve({
              profile: label,
              resolution: `${width}x${height}`,
              frame_bytes: packet.length,
              frames_sent: framesCount,
              loopback_total_ms: Math.round(totalMs * 10) / 10,
              loopback_fps: fps,
              loopback_mbps: mbpsLoopback,
              wan_10mbps_ceiling_fps: maxFpsAt10Mbps,
              wan_50mbps_ceiling_fps: maxFpsAt50Mbps
            });
          });
        }
      });

      const maybeStart = () => {
        if (aClient.readyState === WebSocket.OPEN && vClient.readyState === WebSocket.OPEN) {
          tStart = performance.now();
          for (let i = 0; i < framesCount; i++) {
            aClient.send(packet, { binary: true });
          }
        }
      };
      aClient.on('open', maybeStart);
      vClient.on('open', maybeStart);
      aClient.on('error', reject);
      vClient.on('error', reject);
    });
  });
}

async function main() {
  console.log('\n================================================================');
  console.log('📊 CYBERVPS REMOTE DESKTOP CAPTURE & RELAY BENCHMARK');
  console.log('================================================================\n');

  const cap = await measureHostCapture();
  console.log('[1] Host Capture + JPEG Encode:', JSON.stringify(cap));

  const results = [];
  // Realistic JPEG Q85 frame sizes (~180KB @ 1080p, ~320KB @ 1440p, ~750KB @ 4K)
  results.push(await benchmarkWsRelay('1080p_Q85', 1920, 1080, 180 * 1024, 20));
  results.push(await benchmarkWsRelay('1440p_Q85', 2560, 1440, 320 * 1024, 20));
  results.push(await benchmarkWsRelay('4K_Q85', 3840, 2160, 750 * 1024, 20));

  console.log('\n[2] CVF1 Binary WebSocket Relay Throughput (Loopback + WAN Ceiling):');
  for (const r of results) {
    console.log(
      `  * ${r.profile} (${r.resolution}, ${Math.round(r.frame_bytes / 1024)} KB/frame): ` +
      `Loopback=${r.loopback_fps} FPS (${r.loopback_mbps} Mbps, ${r.loopback_total_ms}ms/20f) | ` +
      `WAN 10Mbps max=${r.wan_10mbps_ceiling_fps} FPS | WAN 50Mbps max=${r.wan_50mbps_ceiling_fps} FPS`
    );
  }
  console.log('');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Benchmark error:', err);
    process.exit(1);
  });
}

module.exports = { measureHostCapture, benchmarkWsRelay };
