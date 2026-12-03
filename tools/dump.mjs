import WebSocket from "ws";
const ws = new WebSocket("ws://127.0.0.1:8765/ws", { origin: "http://127.0.0.1:8765" });
const ids = {}; let first = {}; let status;
ws.on("message", (d, bin) => {
  if (!bin) { status = String(d); return; }
  const slot = d[0], id = d[1];
  const k = `${slot}:0x${id.toString(16)}`; ids[k] = (ids[k] || 0) + 1;
  if (!first[k]) first[k] = d.subarray(1, 48).toString("hex");
});
setTimeout(() => { console.log(status); console.log(ids); console.log(first); process.exit(0); }, 3000);
