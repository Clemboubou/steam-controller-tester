// Local bridge between the Steam Controller (2026) and the web page.
// Reads the controller as raw HID (node-hid), turns "lizard mode" off the way
// SDL does (SDL_hidapi_steam_triton.c), and relays reports to the page over WebSocket.
// Works in any browser, Firefox included.

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import HID from "node-hid";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 8765);
const HOST = "127.0.0.1";
const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "public");

const VALVE = 0x28de;
// 0x1302 USB-C cable, 0x1303 Bluetooth, 0x1304 Puck (Proteus), 0x1305 Nereid dongle
const TRITON_PIDS = new Set([0x1302, 0x1303, 0x1304, 0x1305]);
const STATE_IDS = new Set([0x42, 0x45, 0x47]);

// ---------- Reports sent to the controller (from SDL controller_structs.h) ----------

const ID_SET_SETTINGS_VALUES = 0x87;
const SETTING_LIZARD_MODE = 9;
const SETTING_IMU_MODE = 48;
const IMU_RAW_ACCEL_GYRO = 0x0008 | 0x0010;

function settingsReport() {
  const buf = new Array(64).fill(0);
  buf[0] = 0x01; // report ID
  buf[1] = ID_SET_SETTINGS_VALUES;
  buf[2] = 6; // two 3-byte settings
  buf[3] = SETTING_LIZARD_MODE;
  buf[4] = 0; // LIZARD_MODE_OFF (u16 LE)
  buf[5] = 0;
  buf[6] = SETTING_IMU_MODE;
  buf[7] = IMU_RAW_ACCEL_GYRO & 0xff;
  buf[8] = IMU_RAW_ACCEL_GYRO >> 8;
  return buf;
}

const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const i8 = (v) => (v < 0 ? 256 + v : v) & 0xff;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

function rumbleReport(low, high) {
  // ID_OUT_REPORT_HAPTIC_RUMBLE: type u8, intensity u16, left{speed u16, gain i8}, right{...}
  return [0x80, 0, ...u16(0), ...u16(low), 0, ...u16(high), 0];
}

function pulseReport(side, onUs, offUs, repeat) {
  // ID_OUT_REPORT_HAPTIC_PULSE: side u8, on_us u16, off_us u16, repeat_count u16
  return [0x81, side, ...u16(onUs), ...u16(offUs), ...u16(repeat)];
}

function commandReport(side, command, gainDb) {
  // ID_OUT_REPORT_HAPTIC_COMMAND: side u8, command u8 (1 tick, 2 click...), gain_db i8
  return [0x82, side, command, i8(gainDb)];
}

function toneReport(side, gainDb, freq, durMs, lfoFreq, lfoDepth) {
  // ID_OUT_REPORT_HAPTIC_LFO_TONE: side, gain_db, frequency u16, duration_ms u16, lfo_freq u16, lfo_depth u8
  return [0x83, side, i8(gainDb), ...u16(freq), ...u16(durMs), ...u16(lfoFreq), lfoDepth];
}

// ---------- HID interfaces ----------

const clients = new Set(); // connected pages
const devices = new Map(); // path -> { hid, info, slot, active, lastState, err }
let nextSlot = 1;

// Every HID call is asynchronous (HIDAsync): a Puck slot with no controller
// can block for seconds and must not freeze the server.
async function candidates() {
  return (await HID.devicesAsync()).filter(
    (d) =>
      d.vendorId === VALVE &&
      TRITON_PIDS.has(d.productId) &&
      d.usagePage === 0xff00 &&
      d.usage !== 0x0002 // the Puck's "pogo pin" interface: never useful
  );
}

let scanning = false;
async function scan() {
  if (scanning) return;
  scanning = true;
  let list;
  try {
    list = await candidates();
  } catch (e) {
    scanning = false;
    return;
  }
  for (const info of list) {
    if (devices.has(info.path)) continue;
    try {
      const hid = await HID.HIDAsync.open(info.path);
      const entry = { hid, info, slot: nextSlot++ & 0xff, active: false, lastState: 0, err: null, count: 0, busy: false };
      devices.set(info.path, entry);
      hid.on("data", (data) => onData(entry, data));
      hid.on("error", () => closeDevice(info.path));
      heartbeat(entry);
    } catch (e) {
      // Interface busy or unavailable: retry on the next scan.
    }
  }
  for (const path of devices.keys()) {
    if (!list.some((d) => d.path === path)) closeDevice(path);
  }
  scanning = false;
}

function closeDevice(path) {
  const entry = devices.get(path);
  if (!entry) return;
  devices.delete(path);
  entry.hid.close().catch(() => {});
}

async function heartbeat(entry) {
  if (entry.busy) return;
  entry.busy = true;
  try {
    await entry.hid.sendFeatureReport(settingsReport());
    entry.err = null;
  } catch (e) {
    // Expected on a Puck slot with no paired controller.
    entry.err = "silent";
  }
  entry.busy = false;
}

function onData(entry, data) {
  const id = data[0];
  entry.count++;
  if (STATE_IDS.has(id)) {
    entry.active = true;
    entry.lastState = Date.now();
  } else if (id === 0x79 || id === 0x46) {
    entry.active = data[1] === 2 ? true : data[1] === 1 ? false : entry.active;
    if (entry.active) heartbeat(entry);
  }
  if (clients.size === 0) return;
  const frame = Buffer.allocUnsafe(data.length + 1);
  frame[0] = entry.slot;
  data.copy ? data.copy(frame, 1) : frame.set(data, 1);
  for (const ws of clients) if (ws.readyState === 1) ws.send(frame, { binary: true });
}

function activeDevices() {
  const now = Date.now();
  return [...devices.values()].filter((d) => d.active && now - d.lastState < 1500);
}

function writeAll(report) {
  for (const d of activeDevices()) {
    d.hid.write(report).catch(() => {
      d.err = "write refused";
    });
  }
}

// The controller stops rumbling after about 50 ms, so SDL resends it every 40 ms.
let rumble = { low: 0, high: 0, until: 0 };
setInterval(() => {
  if (!rumble.low && !rumble.high) return;
  if (Date.now() > rumble.until) {
    rumble = { low: 0, high: 0, until: 0 };
    writeAll(rumbleReport(0, 0));
    return;
  }
  writeAll(rumbleReport(rumble.low, rumble.high));
}, 40);

setInterval(scan, 1500);
setInterval(() => devices.forEach(heartbeat), 2000);
scan();

// ---------- Is Steam running? ----------

let steamRunning = false;
function checkSteam() {
  if (process.platform !== "win32") return;
  execFile("tasklist", ["/FI", "IMAGENAME eq steam.exe", "/NH"], { windowsHide: true }, (err, out) => {
    steamRunning = !err && /steam\.exe/i.test(out);
  });
}
setInterval(checkSteam, 5000);
checkSteam();

// ---------- Web server + WebSocket ----------

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws, req) => {
  // Only accept the page served by this bridge, or the online version (for browsers without WebHID).
  const origin = req.headers.origin || "";
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) && origin !== "https://clemboubou.github.io") {
    ws.close();
    return;
  }
  clients.add(ws);
  ws.on("close", () => clients.delete(ws));
  ws.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    handleCommand(msg);
  });
});

function handleCommand(msg) {
  const side = clamp(msg.side ?? 3, 1, 3);
  switch (msg.type) {
    case "rumble": {
      const low = clamp(msg.low, 0, 65535);
      const high = clamp(msg.high, 0, 65535);
      const ms = clamp(msg.ms ?? 600, 0, 5000);
      rumble = { low, high, until: Date.now() + ms };
      writeAll(rumbleReport(low, high));
      break;
    }
    case "stop":
      rumble = { low: 0, high: 0, until: 0 };
      writeAll(rumbleReport(0, 0));
      break;
    case "command":
      writeAll(commandReport(side, clamp(msg.command, 0, 7), clamp(msg.gain ?? 0, -24, 6)));
      break;
    case "pulse":
      writeAll(pulseReport(side, clamp(msg.on ?? 2000, 0, 65535), clamp(msg.off ?? 8000, 0, 65535), clamp(msg.repeat ?? 20, 0, 1000)));
      break;
    case "tone":
      writeAll(toneReport(side, clamp(msg.gain ?? 0, -24, 6), clamp(msg.freq ?? 200, 20, 1000), clamp(msg.ms ?? 300, 0, 3000), clamp(msg.lfo ?? 0, 0, 100), clamp(msg.depth ?? 0, 0, 100)));
      break;
  }
}

setInterval(() => {
  const status = JSON.stringify({
    type: "status",
    steam: steamRunning,
    devices: [...devices.values()].map((d) => ({
      slot: d.slot,
      pid: d.info.productId,
      iface: d.info.interface,
      product: d.info.product || "",
      active: d.active && Date.now() - d.lastState < 1500,
      err: d.err,
    })),
  });
  for (const ws of clients) if (ws.readyState === 1) ws.send(status);
}, 1000);

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`Steam Controller Tester: ${url}`);
  console.log("Keep this window open. Close it to stop.");
  if (process.argv.includes("--open")) openBrowser(url);
});

function openBrowser(url) {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  execFile(cmd, args, { windowsHide: true }).on("error", () => {});
}

function shutdown() {
  try {
    writeAll(rumbleReport(0, 0));
  } catch {}
  // With no new heartbeat, the controller turns lizard mode back on by itself (watchdog).
  for (const path of [...devices.keys()]) closeDevice(path);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
