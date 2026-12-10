// Records raw IMU for N seconds and prints, every 0.5 s, the angle turned on each raw gyro
// axis (deg) and the mean accelerometer (g). Usage: node tools/imu-trace.mjs [seconds]
import WebSocket from "ws";
const seconds = Number(process.argv[2] || 10);
const ws = new WebSocket("ws://127.0.0.1:8765/ws", { origin: "http://127.0.0.1:8765" });
const t0 = performance.now();
let last = null, bucket = 0, ang = [0, 0, 0], acc = [0, 0, 0], n = 0;
const f = (v) => v.toFixed(0).padStart(5);
const g2 = (v) => v.toFixed(2).padStart(6);
function flush() {
  if (n) console.log(`${(bucket * 0.5).toFixed(1).padStart(4)}s  gyro X${f(ang[0])} Y${f(ang[1])} Z${f(ang[2])}   accel X${g2(acc[0] / n)} Y${g2(acc[1] / n)} Z${g2(acc[2] / n)}`);
  ang = [0, 0, 0]; acc = [0, 0, 0]; n = 0;
}
ws.on("message", (d, bin) => {
  if (!bin || ![0x42, 0x45, 0x47].includes(d[1])) return;
  const p = d.subarray(2);
  if (p.length < 45) return;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const now = performance.now();
  const b = Math.floor((now - t0) / 500);
  if (b !== bucket) { flush(); bucket = b; }
  const dt = last === null ? 0 : (now - last) / 1000;
  last = now;
  for (let i = 0; i < 3; i++) {
    ang[i] += (dv.getInt16(39 + 2 * i, true) / 32768) * 2000 * dt;
    acc[i] += (dv.getInt16(33 + 2 * i, true) / 32768) * 2;
  }
  n++;
});
setTimeout(() => { flush(); process.exit(0); }, seconds * 1000);
