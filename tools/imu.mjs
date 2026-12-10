// Records raw IMU axes from the bridge for a few seconds and summarizes them.
// Usage: node tools/imu.mjs [seconds]
// Prints mean accelerometer (g) and, per gyro axis, the integrated angle (°) and peak rate (°/s),
// so a known gesture (tilt nose up, turn left, roll right) shows which raw axis carries it.
import WebSocket from "ws";

const seconds = Number(process.argv[2] || 4);
const ws = new WebSocket("ws://127.0.0.1:8765/ws", { origin: "http://127.0.0.1:8765" });
const acc = [0, 0, 0];
const ang = [0, 0, 0];
const peak = [0, 0, 0];
let n = 0;
let lastTs = null;

ws.on("message", (d, bin) => {
  if (!bin) return;
  const id = d[1];
  if (id !== 0x42 && id !== 0x45 && id !== 0x47) return;
  const p = d.subarray(2);
  if (p.length < 45) return;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const a = [33, 35, 37].map((o) => (dv.getInt16(o, true) / 32768) * 2);
  const g = [39, 41, 43].map((o) => (dv.getInt16(o, true) / 32768) * 2000);
  const now = performance.now();
  const dt = lastTs === null ? 0 : (now - lastTs) / 1000;
  lastTs = now;
  for (let i = 0; i < 3; i++) {
    acc[i] += a[i];
    ang[i] += g[i] * dt;
    if (Math.abs(g[i]) > Math.abs(peak[i])) peak[i] = g[i];
  }
  n++;
});

setTimeout(() => {
  const f = (v) => v.toFixed(2).padStart(7);
  console.log(`samples ${n}`);
  console.log(`accel mean (g)   X ${f(acc[0] / n)}  Y ${f(acc[1] / n)}  Z ${f(acc[2] / n)}`);
  console.log(`gyro angle (deg) X ${f(ang[0])}  Y ${f(ang[1])}  Z ${f(ang[2])}`);
  console.log(`gyro peak (dps)  X ${f(peak[0])}  Y ${f(peak[1])}  Z ${f(peak[2])}`);
  process.exit(0);
}, seconds * 1000);
