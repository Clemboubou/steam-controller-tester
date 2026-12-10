// Steam Controller (2026) tester: decodes the controller's HID reports (WebHID or server.mjs bridge).
// Format taken from SDL: src/joystick/hidapi/SDL_hidapi_steam_triton.c and steam/controller_structs.h.

"use strict";

// ---------- Buttons (32-bit mask, TritonButtons in SDL) ----------

const B = {
  A: 0x00000001, B: 0x00000002, X: 0x00000004, Y: 0x00000008,
  // SDL calls 0x40 "VIEW" and 0x4000 "MENU", but maps them to START and BACK: on the controller,
  // 0x40 is the right button (Menu, ≡) and 0x4000 the left one (View, ⧉).
  QAM: 0x00000010, R3: 0x00000020, MENU: 0x00000040, R4: 0x00000080,
  R5: 0x00000100, R1: 0x00000200, DOWN: 0x00000400, RIGHT: 0x00000800,
  LEFT: 0x00001000, UP: 0x00002000, VIEW: 0x00004000, L3: 0x00008000,
  STEAM: 0x00010000, L4: 0x00020000, L5: 0x00040000, L1: 0x00080000,
  RSTICK_TOUCH: 0x00100000, RPAD_TOUCH: 0x00200000, RPAD_CLICK: 0x00400000, R2_CLICK: 0x00800000,
  LSTICK_TOUCH: 0x01000000, LPAD_TOUCH: 0x02000000, LPAD_CLICK: 0x04000000, L2_CLICK: 0x08000000,
  RGRIP_TOUCH: 0x10000000, LGRIP_TOUCH: 0x20000000,
};
const BIT_NAMES = Object.entries(B);

// ---------- Current state ----------

const st = {
  buttons: 0,
  lt: 0, rt: 0,
  lx: 0, ly: 0, rx: 0, ry: 0,
  lpx: 0.5, lpy: 0.5, lpp: 0, rpx: 0.5, rpy: 0.5, rpp: 0,
  gyro: [0, 0, 0], // °/s: pitch (front up +), yaw (right +), roll (right side down +)
  accel: [0, 0, 0], // g, device axes
  // Device axes (measured): X to the right, Y toward the triggers, Z out of the face.
  battery: null,
  seq: 0,
};

const fusion = { q: [1, 0, 0, 0], ref: null, bias: [0, 0, 0], still: 0, t: 0, ts16: null, ts32: null };
let connected = false; // WebSocket bridge
let active = false; // controller is sending its state
let lastStateAt = -Infinity;
let primarySlot = null;
let stateCount = 0;
let rate = 0;
const lastHex = new Map();
let devicesInfo = [];
let steamOpen = false;

// ---------- Decoding ----------

function decode(slot, id, dv) {
  if (id === 0x42 || id === 0x45 || id === 0x47) {
    if (dv.byteLength < 45) return;
    if (primarySlot === null || performance.now() - lastStateAt > 1500) primarySlot = slot;
    if (slot !== primarySlot) return;
    lastStateAt = performance.now();
    stateCount++;

    st.seq = dv.getUint8(0);
    st.buttons = dv.getUint32(1, true);
    st.lt = Math.max(0, dv.getInt16(5, true)) / 32767;
    st.rt = Math.max(0, dv.getInt16(7, true)) / 32767;
    st.lx = dv.getInt16(9, true) / 32768;
    st.ly = -dv.getInt16(11, true) / 32768; // down = positive, like the Gamepad API
    st.rx = dv.getInt16(13, true) / 32768;
    st.ry = -dv.getInt16(15, true) / 32768;

    const o = id === 0x47 ? 19 : 17; // 0x47 adds a trackpad timestamp
    st.lpx = dv.getInt16(o, true) / 65536 + 0.5;
    st.lpy = -dv.getInt16(o + 2, true) / 65536 + 0.5;
    st.lpp = dv.getUint16(o + 4, true) / 32768;
    st.rpx = dv.getInt16(o + 6, true) / 65536 + 0.5;
    st.rpy = -dv.getInt16(o + 8, true) / 65536 + 0.5;
    st.rpp = dv.getUint16(o + 10, true) / 32768;

    const ax = dv.getInt16(33, true), ay = dv.getInt16(35, true), az = dv.getInt16(37, true);
    const gx = dv.getInt16(39, true), gy = dv.getInt16(41, true), gz = dv.getInt16(43, true);
    const G = 2000 / 32768;
    const A = 2 / 32768;
    const rawGyro = [gx * G, gy * G, gz * G];
    st.accel = [ax * A, ay * A, az * A];
    st.gyro = [rawGyro[0] - fusion.bias[0], -(rawGyro[2] - fusion.bias[2]), rawGyro[1] - fusion.bias[1]];

    // Time between IMU samples, from the controller's own clock.
    let dt = 0;
    if (id === 0x47) {
      const ts = dv.getUint16(31, true); // units of 32 µs
      if (fusion.ts16 !== null) dt = ((ts - fusion.ts16) & 0xffff) * 32e-6;
      fusion.ts16 = ts;
    } else {
      const ts = dv.getUint32(29, true); // µs
      if (fusion.ts32 !== null) dt = ((ts - fusion.ts32) >>> 0) * 1e-6;
      fusion.ts32 = ts;
    }
    if (dt > 0 && dt < 0.05) fuse(rawGyro, st.accel, dt);
  } else if (id === 0x43 && dv.byteLength >= 2) {
    st.battery = { state: dv.getUint8(0), level: dv.getUint8(1) };
  }
}

// ---------- Connection ----------
// Two ways to reach the controller:
//  - "webhid": the page talks to the controller directly (Chrome, Edge, Opera on desktop);
//  - "bridge": the page is served by server.mjs, which reads the controller with node-hid
//    (any browser, Firefox included).

const VALVE = 0x28de;
// 0x1302 USB-C cable, 0x1303 Bluetooth, 0x1304 Puck, 0x1305 Nereid dongle
const TRITON_PIDS = [0x1302, 0x1303, 0x1304, 0x1305];
const STATE_IDS = [0x42, 0x45, 0x47];
const params = new URLSearchParams(location.search);
const isLocalHost = ["127.0.0.1", "localhost"].includes(location.hostname);
// Online without WebHID (Firefox, Safari): fall back to the local bridge if it runs.
let mode = params.has("demo")
  ? "demo"
  : isLocalHost && !params.has("webhid")
    ? "bridge"
    : "hid" in navigator
      ? "webhid"
      : "remote";
const BRIDGE_URL = isLocalHost ? `ws://${location.host}/ws` : "ws://127.0.0.1:8765/ws";

function record(slot, id, dv) {
  const bytes = new Uint8Array(dv.byteLength + 1);
  bytes[0] = id;
  bytes.set(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength), 1);
  lastHex.set(`${slot}:${id}`, { slot, id, bytes, at: performance.now() });
  decode(slot, id, dv);
}

// ----- Bridge (server.mjs) -----

let ws = null;
function connectBridge() {
  try {
    ws = new WebSocket(BRIDGE_URL);
  } catch {
    setTimeout(connectBridge, 3000);
    return;
  }
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    connected = true;
  };
  ws.onclose = () => {
    connected = false;
    setTimeout(connectBridge, mode === "remote" ? 3000 : 1500);
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      const msg = JSON.parse(ev.data);
      if (msg.type === "status") {
        devicesInfo = msg.devices;
        steamOpen = msg.steam;
      }
      return;
    }
    const u8 = new Uint8Array(ev.data);
    if (u8.length < 2) return;
    record(u8[0], u8[1], new DataView(ev.data, 2));
  };
}

// ----- WebHID (same protocol as server.mjs, from SDL) -----

const hidDevs = new Map(); // HIDDevice -> { slot, active, lastState, err, busy }
let nextHidSlot = 1;

const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const i8 = (v) => (v < 0 ? 256 + v : v) & 0xff;
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

function isUsable(d) {
  return (
    d.vendorId === VALVE &&
    TRITON_PIDS.includes(d.productId) &&
    d.collections.some((c) => c.usagePage === 0xff00 && c.usage !== 0x0002) // skip the Puck's pogo-pin interface
  );
}

// Windows wants reports of exactly the declared length: pad to the descriptor's size.
function fit(device, kind, id, bytes) {
  let n = null;
  for (const c of device.collections) {
    for (const r of c[kind] || []) {
      if (r.reportId === id) n = Math.ceil(r.items.reduce((s, it) => s + it.reportSize * it.reportCount, 0) / 8);
    }
  }
  const out = new Uint8Array(n ?? bytes.length);
  out.set(bytes.slice(0, out.length));
  return out;
}

// ID_SET_SETTINGS_VALUES (0x87): lizard mode off (setting 9 = 0), raw IMU on (setting 48 = 0x18).
const SETTINGS = [0x87, 6, 9, 0, 0, 48, 0x18, 0];

async function hidHeartbeat(device, e) {
  if (e.busy || !device.opened) return;
  e.busy = true;
  try {
    await device.sendFeatureReport(1, fit(device, "featureReports", 1, SETTINGS));
    e.err = null;
  } catch {
    e.err = "silent"; // expected on a Puck slot with no paired controller
  }
  e.busy = false;
}

async function openHid(device) {
  if (hidDevs.has(device) || !isUsable(device)) return;
  const e = { slot: nextHidSlot++, active: false, lastState: 0, err: null, busy: false };
  hidDevs.set(device, e);
  try {
    if (!device.opened) await device.open();
  } catch {
    e.err = "busy";
    return;
  }
  device.addEventListener("inputreport", (ev) => {
    const id = ev.reportId;
    if (STATE_IDS.includes(id)) {
      e.active = true;
      e.lastState = performance.now();
    } else if ((id === 0x79 || id === 0x46) && ev.data.byteLength) {
      const state = ev.data.getUint8(0);
      if (state === 2) {
        e.active = true;
        hidHeartbeat(device, e);
      } else if (state === 1) e.active = false;
    }
    record(e.slot, id, ev.data);
  });
  hidHeartbeat(device, e);
}

function hidActive() {
  const now = performance.now();
  return [...hidDevs].filter(([, e]) => e.active && now - e.lastState < 1500);
}

function hidWrite(id, payload) {
  for (const [device, e] of hidActive()) {
    device.sendReport(id, fit(device, "outputReports", id, payload)).catch(() => (e.err = "write refused"));
  }
}

// The controller stops rumbling after ~50 ms, so it is resent every 40 ms (like SDL).
let hidRumble = { low: 0, high: 0, until: 0 };
const rumblePayload = (low, high) => [0, ...u16(0), ...u16(low), 0, ...u16(high), 0];

function hidCommand(msg) {
  const side = clampInt(msg.side ?? 3, 1, 3);
  switch (msg.type) {
    case "rumble":
      hidRumble = { low: clampInt(msg.low, 0, 65535), high: clampInt(msg.high, 0, 65535), until: performance.now() + clampInt(msg.ms ?? 600, 0, 5000) };
      hidWrite(0x80, rumblePayload(hidRumble.low, hidRumble.high));
      break;
    case "stop":
      hidRumble = { low: 0, high: 0, until: 0 };
      hidWrite(0x80, rumblePayload(0, 0));
      break;
    case "command": // side, command (1 tick, 2 click), gain dB
      hidWrite(0x82, [side, clampInt(msg.command, 0, 7), i8(clampInt(msg.gain ?? 0, -24, 6))]);
      break;
    case "pulse": // side, on µs, off µs, repeat count
      hidWrite(0x81, [side, ...u16(clampInt(msg.on ?? 2000, 0, 65535)), ...u16(clampInt(msg.off ?? 8000, 0, 65535)), ...u16(clampInt(msg.repeat ?? 20, 0, 1000))]);
      break;
    case "tone": // side, gain dB, frequency, duration ms, LFO frequency, LFO depth
      hidWrite(0x83, [side, i8(clampInt(msg.gain ?? 0, -24, 6)), ...u16(clampInt(msg.freq ?? 200, 20, 1000)), ...u16(clampInt(msg.ms ?? 300, 0, 3000)), ...u16(clampInt(msg.lfo ?? 0, 0, 100)), clampInt(msg.depth ?? 0, 0, 100)]);
      break;
  }
}

function startWebHid() {
  connected = true;
  navigator.hid.getDevices().then((list) => list.forEach(openHid));
  navigator.hid.addEventListener("connect", (ev) => openHid(ev.device));
  navigator.hid.addEventListener("disconnect", (ev) => hidDevs.delete(ev.device));
  setInterval(() => hidDevs.forEach((e, d) => hidHeartbeat(d, e)), 2000);
  setInterval(() => {
    if (!hidRumble.low && !hidRumble.high) return;
    if (performance.now() > hidRumble.until) hidCommand({ type: "stop" });
    else hidWrite(0x80, rumblePayload(hidRumble.low, hidRumble.high));
  }, 40);
  setInterval(() => {
    const now = performance.now();
    devicesInfo = [...hidDevs].map(([d, e]) => ({
      slot: e.slot,
      pid: d.productId,
      iface: d.collections.map((c) => c.usagePage.toString(16)).join("/"),
      active: e.active && now - e.lastState < 1500,
      err: e.err,
    }));
  }, 500);
  $("connectBtn").addEventListener("click", async () => {
    try {
      const picked = await navigator.hid.requestDevice({
        filters: TRITON_PIDS.map((productId) => ({ vendorId: VALVE, productId })),
        exclusionFilters: [{ vendorId: VALVE, productId: 0x1304, usagePage: 0xff00, usage: 0x0002 }],
      });
      picked.forEach(openHid);
    } catch {}
  });
}

function send(obj) {
  if (mode === "webhid") hidCommand(obj);
  else if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// ---------- Tabs ----------

let tab = "buttons";
document.querySelectorAll(".tab").forEach((b) =>
  b.addEventListener("click", () => {
    tab = b.dataset.tab;
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === b));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("on", p.id === `tab-${tab}`));
    if (tab !== "haptics") send({ type: "stop" });
  })
);

// ---------- Controller diagram ----------

const NS = "http://www.w3.org/2000/svg";
const ov = {};

function mk(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}

async function buildController() {
  const svgText = await (await fetch("sc2.svg")).text();
  const host = document.getElementById("pad");
  host.innerHTML = svgText;
  const svg = host.querySelector("svg");
  const g = mk("g", { class: "ov" }, svg);

  const key = (name, shape, label) => {
    const e = mk(shape.tag, { class: "key", ...shape.a }, g);
    if (label) {
      const cx = shape.a.cx ?? shape.a.x + shape.a.width / 2;
      const cy = shape.a.cy ?? shape.a.y + shape.a.height / 2;
      mk("text", { class: "lbl", x: cx, y: cy }, g).textContent = label;
    }
    ov[name] = e;
  };
  const circle = (cx, cy, r) => ({ tag: "circle", a: { cx, cy, r } });
  const rect = (x, y, width, height, rx) => ({ tag: "rect", a: { x, y, width, height, rx } });

  // Coordinates taken from the drawing's AREA_* zones.
  key("A", circle(561, 149.4, 21), "A");
  key("B", circle(597.2, 110.7, 21), "B");
  key("X", circle(521.8, 107.5, 20.5), "X");
  key("Y", circle(560.6, 67.8, 21), "Y");
  key("STEAM", circle(345.4, 105.4, 22));
  key("VIEW", rect(200, 47.5, 43, 17, 8.5));
  key("MENU", rect(448, 47.5, 44, 17, 8.5));
  key("QAM", rect(316, 282, 55, 21, 10.5), "···");
  key("UP", rect(111, 55, 33, 34, 6));
  key("DOWN", rect(111, 122, 33, 34, 6));
  key("LEFT", rect(77, 89, 34, 33, 6));
  key("RIGHT", rect(144, 89, 34, 33, 6));

  // Back buttons (L4/L5/R4/R5), drawn on the grips.
  const paddle = (name, cx, cy) => {
    ov[name] = mk("rect", { class: "paddle", x: cx - 24, y: cy - 15, width: 48, height: 30, rx: 9 }, g);
    mk("text", { class: "lbl", x: cx, y: cy }, g).textContent = name;
  };
  paddle("L4", 90, 292);
  paddle("L5", 95, 378);
  paddle("R4", 598, 292);
  paddle("R5", 593, 378);

  // Sticks: moving cap + touch ring.
  const stick = (name, cx, cy) => {
    const grp = mk("g", {}, g);
    ov[name + "cap"] = mk("circle", { class: "cap", cx, cy, r: 30 }, grp);
    ov[name + "ring"] = mk("circle", { class: "ring", cx, cy, r: 34 }, grp);
    ov[name] = grp;
  };
  stick("LS", 241.9, 152.6);
  stick("RS", 447.3, 152.4);

  // Touch point on the trackpads.
  ov.LT_dot = mk("circle", { class: "touch", cx: 0, cy: 0, r: 7 }, g);
  ov.RT_dot = mk("circle", { class: "touch", cx: 0, cy: 0, r: 7 }, g);

  for (const id of ["LB", "RB", "LT", "RT", "LPAD", "RPAD", "LGRIPTOUCH", "RGRIPTOUCH"]) ov["svg_" + id] = svg.getElementById(id);
}

function on(mask) {
  return (st.buttons & mask) !== 0;
}

function mixTrigger(v) {
  // Grey (#3d4148) to accent (#3fb6e8) depending on pressure.
  const a = [61, 65, 72], b = [63, 182, 232];
  return `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * v)).join(",")})`;
}

function drawController() {
  if (!ov.A) return;
  for (const k of ["A", "B", "X", "Y", "STEAM", "VIEW", "MENU", "QAM", "UP", "DOWN", "LEFT", "RIGHT", "L4", "L5", "R4", "R5"]) {
    ov[k].classList.toggle("on", on(B[k]));
  }
  ov.svg_LB?.classList.toggle("on", on(B.L1));
  ov.svg_RB?.classList.toggle("on", on(B.R1));
  if (ov.svg_LT) {
    ov.svg_LT.style.fill = mixTrigger(st.lt);
    ov.svg_LT.classList.toggle("click", on(B.L2_CLICK));
  }
  if (ov.svg_RT) {
    ov.svg_RT.style.fill = mixTrigger(st.rt);
    ov.svg_RT.classList.toggle("click", on(B.R2_CLICK));
  }
  ov.svg_LPAD?.classList.toggle("on", on(B.LPAD_CLICK));
  ov.svg_RPAD?.classList.toggle("on", on(B.RPAD_CLICK));
  ov.svg_LGRIPTOUCH?.classList.toggle("on", on(B.LGRIP_TOUCH));
  ov.svg_RGRIPTOUCH?.classList.toggle("on", on(B.RGRIP_TOUCH));

  const T = 15;
  ov.LS.setAttribute("transform", `translate(${(st.lx * T).toFixed(2)} ${(st.ly * T).toFixed(2)})`);
  ov.RS.setAttribute("transform", `translate(${(st.rx * T).toFixed(2)} ${(st.ry * T).toFixed(2)})`);
  ov.LScap.classList.toggle("on", on(B.L3));
  ov.RScap.classList.toggle("on", on(B.R3));
  ov.LSring.classList.toggle("on", on(B.LSTICK_TOUCH));
  ov.RSring.classList.toggle("on", on(B.RSTICK_TOUCH));

  // Trackpads: measured zones (LPAD 133→287 × 213→370, RPAD 401→554 × 214→371).
  const dot = (el, touch, x, y, p, x0, y0, w, h) => {
    el.classList.toggle("on", touch);
    el.setAttribute("cx", (x0 + 14 + x * (w - 28)).toFixed(1));
    el.setAttribute("cy", (y0 + 14 + y * (h - 28)).toFixed(1));
    el.setAttribute("r", (6 + p * 10).toFixed(1));
  };
  dot(ov.LT_dot, on(B.LPAD_TOUCH), st.lpx, st.lpy, st.lpp, 133.4, 213.3, 153.6, 157);
  dot(ov.RT_dot, on(B.RPAD_TOUCH), st.rpx, st.rpy, st.rpp, 401.1, 213.6, 153.1, 157.3);

  setBar("mL2", st.lt);
  setBar("mR2", st.rt);
  $("vL2").textContent = `${Math.round(st.lt * 100)}%`;
  $("vR2").textContent = `${Math.round(st.rt * 100)}%`;
}

const $ = (id) => document.getElementById(id);
function setBar(id, v) {
  $(id).style.width = `${Math.max(0, Math.min(1, v)) * 100}%`;
}

// ---------- Drift ----------

const trails = { L: [], R: [] };

function drawDrift(side) {
  const c = $(`drift${side}`);
  const ctx = c.getContext("2d");
  const W = c.width, R = W / 2 - 14, C = W / 2;
  const zoom = $("zoom").checked ? 5 : 1;
  const x = side === "L" ? st.lx : st.rx;
  const y = side === "L" ? st.ly : st.ry;
  const touching = on(side === "L" ? B.LSTICK_TOUCH : B.RSTICK_TOUCH);
  const now = performance.now();
  const tr = trails[side];
  tr.push({ x, y, t: now, touching });
  while (tr.length && now - tr[0].t > 2000) tr.shift();

  ctx.clearRect(0, 0, W, W);
  // Guides: 5% and 10% (typical deadzone).
  ctx.strokeStyle = "#2c2f34";
  ctx.lineWidth = 1;
  for (const r of [0.05, 0.1, 0.5, 1]) {
    const rr = Math.min(R, r * R * zoom);
    ctx.beginPath();
    ctx.arc(C, C, rr, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(C - R, C);
  ctx.lineTo(C + R, C);
  ctx.moveTo(C, C - R);
  ctx.lineTo(C, C + R);
  ctx.stroke();

  const P = (v) => C + Math.max(-1, Math.min(1, v * zoom)) * R;
  ctx.strokeStyle = "rgba(63,182,232,0.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  tr.forEach((p, i) => (i ? ctx.lineTo(P(p.x), P(p.y)) : ctx.moveTo(P(p.x), P(p.y))));
  ctx.stroke();
  ctx.fillStyle = "#3fb6e8";
  ctx.beginPath();
  ctx.arc(P(x), P(y), 7, 0, Math.PI * 2);
  ctx.fill();

  // Verdict: max offset at rest over 2 s, thumb off (capacitive sensor).
  const v = $(`drift${side}v`);
  const rest = tr.filter((p) => !p.touching);
  if (touching) {
    v.textContent = "Let go of the stick";
    v.className = "verdict";
  } else if (rest.length > 20) {
    const m = Math.max(...rest.map((p) => Math.hypot(p.x, p.y))) * 100;
    v.textContent = `${m.toFixed(1)}% · ${m < 5 ? "no drift" : m < 10 ? "slight" : "drift"}`;
    v.className = `verdict ${m < 5 ? "ok" : m < 10 ? "mid" : "bad"}`;
  }
}

// ---------- Trackpads ----------

const padTrails = { L: [], R: [] };

function drawPad(side) {
  const c = $(`tp${side}`);
  const ctx = c.getContext("2d");
  const W = c.width;
  const touch = on(side === "L" ? B.LPAD_TOUCH : B.RPAD_TOUCH);
  const click = on(side === "L" ? B.LPAD_CLICK : B.RPAD_CLICK);
  const x = side === "L" ? st.lpx : st.rpx;
  const y = side === "L" ? st.lpy : st.rpy;
  const p = side === "L" ? st.lpp : st.rpp;
  const tr = padTrails[side];
  const now = performance.now();
  if (touch) tr.push({ x, y, t: now });
  while (tr.length && now - tr[0].t > 1200) tr.shift();

  ctx.clearRect(0, 0, W, W);
  ctx.fillStyle = click ? "rgba(63,182,232,0.22)" : "#1e2023";
  ctx.fillRect(0, 0, W, W);
  ctx.strokeStyle = "#2c2f34";
  ctx.beginPath();
  for (let i = 1; i < 4; i++) {
    ctx.moveTo((W * i) / 4, 0);
    ctx.lineTo((W * i) / 4, W);
    ctx.moveTo(0, (W * i) / 4);
    ctx.lineTo(W, (W * i) / 4);
  }
  ctx.stroke();
  for (let i = 1; i < tr.length; i++) {
    const a = 1 - (now - tr[i].t) / 1200;
    ctx.strokeStyle = `rgba(63,182,232,${a.toFixed(2)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(tr[i - 1].x * W, tr[i - 1].y * W);
    ctx.lineTo(tr[i].x * W, tr[i].y * W);
    ctx.stroke();
  }
  if (touch) {
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(x * W, y * W, 8 + p * 16, 0, Math.PI * 2);
    ctx.fill();
  }
  setBar(`p${side}`, p);
  const v = $(`tp${side}v`);
  v.textContent = click ? "Click" : touch ? `${Math.round(p * 100)}%` : "—";
  v.className = `verdict ${click ? "ok" : ""}`;
}

// ---------- Gyroscope ----------
// Orientation from a Mahony filter: the gyroscope turns the controller, the accelerometer
// pulls pitch and roll back toward gravity so they do not drift. Yaw has no reference and
// drifts slowly; "Recenter" resets it. Gyro bias is learned while the controller is still.

function fuse(g, a, dt) {
  const D = Math.PI / 180;
  const f = fusion;
  const mag = Math.hypot(a[0], a[1], a[2]);
  const moving = Math.hypot(g[0] - f.bias[0], g[1] - f.bias[1], g[2] - f.bias[2]);
  f.still = moving < 3 && Math.abs(mag - 1) < 0.05 ? f.still + dt : 0;
  if (f.still > 0.5) for (let i = 0; i < 3; i++) f.bias[i] += (g[i] - f.bias[i]) * Math.min(1, dt * 2);

  let wx = (g[0] - f.bias[0]) * D, wy = (g[1] - f.bias[1]) * D, wz = (g[2] - f.bias[2]) * D;
  let [qw, qx, qy, qz] = f.q;
  if (mag > 0.7 && mag < 1.3) {
    const ax = a[0] / mag, ay = a[1] / mag, az = a[2] / mag;
    // "Up" as the current orientation predicts it, in device axes.
    const vx = 2 * (qx * qz - qw * qy), vy = 2 * (qw * qx + qy * qz), vz = qw * qw - qx * qx - qy * qy + qz * qz;
    const kp = f.t < 1 ? 10 : 1.5; // converge fast at start, then trust the gyro
    wx += kp * (ay * vz - az * vy);
    wy += kp * (az * vx - ax * vz);
    wz += kp * (ax * vy - ay * vx);
  }
  const h = 0.5 * dt;
  const nw = qw + h * (-qx * wx - qy * wy - qz * wz);
  const nx = qx + h * (qw * wx + qy * wz - qz * wy);
  const ny = qy + h * (qw * wy - qx * wz + qz * wx);
  const nz = qz + h * (qw * wz + qx * wy - qy * wx);
  const n = Math.hypot(nw, nx, ny, nz);
  f.q = [nw / n, nx / n, ny / n, nz / n];
  f.t += dt;
  if (!f.ref && f.t > 1) f.ref = f.q.slice();
}

function rotation([w, x, y, z]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}

// Heading (rotation around the vertical) of a pose, from where its triggers point,
// or from where its face points when it is held upright.
function heading(R) {
  let fx = R[0][1], fy = R[1][1];
  if (Math.hypot(fx, fy) < 0.3) (fx = -R[0][2]), (fy = -R[1][2]);
  return Math.atan2(fx, fy);
}
$("recenter").addEventListener("click", () => (fusion.ref = fusion.q.slice()));

// The 3D model: the controller drawing stacked in thin layers to give it thickness.
(function buildModel() {
  const slab = $("slab");
  const LAYERS = 13, STEP = 2.8;
  for (let i = 0; i < LAYERS; i++) {
    const img = document.createElement("img");
    img.src = "sc2.svg";
    img.alt = "";
    if (i < LAYERS - 1) img.className = "side";
    img.style.transform = `translateZ(${((i - (LAYERS - 1) / 2) * STEP).toFixed(1)}px)`;
    slab.appendChild(img);
  }
})();

function drawGyro() {
  // World orientation (gravity is real, so lying flat looks flat); only the heading is
  // taken relative to the reference pose. World: X right, Y away from you, Z up.
  // Screen (CSS): x right, y down, z toward you. Model: x right, y toward the grips, z out of the face.
  const R = rotation(fusion.q);
  const h = heading(rotation(fusion.ref || fusion.q));
  const c = Math.cos(h), sn = Math.sin(h);
  const Ry = [[c, -sn, 0], [sn, c, 0], [0, 0, 1]];
  const W = [[1, 0, 0], [0, 0, -1], [0, -1, 0]]; // world → screen
  const D = [[1, 0, 0], [0, -1, 0], [0, 0, 1]]; // model ↔ device
  const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const T = mul(mul(mul(W, Ry), R), D);
  const m = (i, j) => T[i][j].toFixed(5);
  $("slab").style.transform = `matrix3d(${m(0, 0)},${m(1, 0)},${m(2, 0)},0,${m(0, 1)},${m(1, 1)},${m(2, 1)},0,${m(0, 2)},${m(1, 2)},${m(2, 2)},0,0,0,0,1)`;
  ["gX", "gY", "gZ"].forEach((id, i) => {
    const v = st.gyro[i];
    const n = Math.max(-1, Math.min(1, v / 360));
    const b = $(id);
    b.style.width = `${Math.abs(n) * 50}%`;
    b.style.left = n < 0 ? `${50 - Math.abs(n) * 50}%` : "50%";
    $(id + "v").textContent = `${Math.round(v)}°/s`;
  });
}

// ---------- Vibration ----------

for (const id of ["rLow", "rHigh"]) {
  $(id).addEventListener("input", () => ($(id + "V").textContent = `${$(id).value}%`));
}
$("rumbleGo").addEventListener("click", () =>
  send({ type: "rumble", low: Math.round(($("rLow").value / 100) * 65535), high: Math.round(($("rHigh").value / 100) * 65535), ms: 1000 })
);
$("rumbleStop").addEventListener("click", () => send({ type: "stop" }));
document.querySelectorAll("[data-h]").forEach((b) =>
  b.addEventListener("click", () => {
    const side = Number(b.dataset.side);
    const h = b.dataset.h;
    if (h === "tick") send({ type: "command", side, command: 1, gain: 0 });
    if (h === "click") send({ type: "command", side, command: 2, gain: 0 });
    if (h === "pulse") send({ type: "pulse", side, on: 3000, off: 12000, repeat: 25 });
    if (h === "tone") send({ type: "tone", side, gain: -6, freq: 220, ms: 400, lfo: 0, depth: 0 });
  })
);
window.addEventListener("blur", () => send({ type: "stop" }));

// ---------- Raw data ----------

const PID = { 0x1302: "USB-C", 0x1303: "Bluetooth", 0x1304: "Puck", 0x1305: "Dongle" };

function drawRaw() {
  const tb = document.querySelector("#devTable tbody");
  tb.innerHTML = devicesInfo
    .map((d) => `<tr><td>${d.slot}</td><td>0x${d.pid.toString(16)} · ${PID[d.pid] || "?"}</td><td>${d.iface}</td><td>${d.active ? "controller" : d.err || "open"}</td></tr>`)
    .join("") || `<tr><td colspan="4" class="muted">No Valve interface found</td></tr>`;
  $("rateLine").textContent = active ? `${rate} reports/s · sequence ${st.seq}` : "—";
  $("bitsLine").textContent = BIT_NAMES.filter(([, m]) => st.buttons & m).map(([n]) => n).join("  ") || "—";
  const now = performance.now();
  $("hexDump").textContent =
    [...lastHex.values()]
      .filter((r) => now - r.at < 5000)
      .sort((a, b) => a.slot - b.slot || a.id - b.id)
      .map((r) => `#${r.slot} 0x${r.id.toString(16).padStart(2, "0")} (${r.bytes.length} B)  ${[...r.bytes].map((x) => x.toString(16).padStart(2, "0")).join(" ")}`)
      .join("\n") || "—";
}

// ---------- Status ----------

function drawStatus() {
  active = performance.now() - lastStateAt < 1500;
  const s = $("status");
  const dev = devicesInfo.find((d) => d.slot === primarySlot);
  const ok = connected;
  if (mode === "remote" && !connected) {
    s.className = "status off";
    $("statusText").textContent = "This browser needs the local helper";
    $("waitText").innerHTML =
      'Firefox and Safari cannot read a controller from a website.<br>' +
      'Use <strong>Chrome, Edge or Opera</strong>, or run the <a href="https://github.com/Clemboubou/steam-controller-tester#run-it-locally-any-browser">small local helper</a>: this page connects to it automatically.';
  } else if (!connected) {
    s.className = "status off";
    $("statusText").textContent = "Bridge stopped";
    $("waitText").textContent = "Run Start.bat (or npm start) again.";
  } else if (!active) {
    s.className = "status wait";
    $("statusText").textContent = "Waiting for the controller…";
    $("waitText").textContent =
      mode === "webhid" && hidDevs.size === 0
        ? "Click Connect, then pick your Steam Controller."
        : devicesInfo.length
          ? "Turn the controller on with the Steam button."
          : "Plug in the Puck or the USB-C cable.";
  } else {
    s.className = "status ok";
    $("statusText").textContent = `Connected${dev ? " · " + (PID[dev.pid] || "") : ""}`;
  }
  const ic = s.querySelector(".ic");
  ic.style.setProperty("--i", `url(icons/${!ok ? "triangle-alert" : active ? "gamepad-2" : "loader-circle"}.svg)`);
  ic.classList.toggle("spin", ok && !active);
  $("waiting").hidden = active;
  $("connectBtn").hidden = mode !== "webhid" || active;
  $("steamWarn").hidden = !steamOpen || active;
  const bat = $("battery");
  bat.hidden = !active || !st.battery;
  if (st.battery) bat.querySelector("span").textContent = `${st.battery.level}%${st.battery.state === 2 ? " · charging" : ""}`;
}

setInterval(() => {
  rate = stateCount;
  stateCount = 0;
}, 1000);

// ---------- Render loop ----------

function frame() {
  drawStatus();
  if (tab === "buttons") drawController();
  if (tab === "drift") (drawDrift("L"), drawDrift("R"));
  if (tab === "pads") (drawPad("L"), drawPad("R"));
  if (tab === "gyro") drawGyro();
  if (tab === "raw") drawRaw();
  requestAnimationFrame(frame);
}

// ---------- Demo mode (?demo) to check the display without a controller ----------

function demo() {
  connected = true;
  devicesInfo = [{ slot: 1, pid: 0x1304, iface: 2, active: true, err: null }];
  primarySlot = 1;
  st.battery = { state: 1, level: 82 };
  const t0 = performance.now();
  setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    lastStateAt = performance.now();
    stateCount++;
    const seqBits = [B.A, B.Y, B.L4, B.R1, B.UP, B.STEAM, B.R5, B.QAM];
    st.buttons = seqBits[Math.floor(t) % seqBits.length] | B.LPAD_TOUCH | B.LGRIP_TOUCH | (t % 4 < 2 ? B.RSTICK_TOUCH : 0);
    st.lt = (Math.sin(t) + 1) / 2;
    st.rt = 0.8;
    st.lx = Math.cos(t * 1.3) * 0.8;
    st.ly = Math.sin(t * 1.3) * 0.8;
    st.rx = 0.012;
    st.ry = -0.008;
    st.lpx = 0.5 + Math.cos(t * 2) * 0.3;
    st.lpy = 0.5 + Math.sin(t * 2) * 0.3;
    st.lpp = 0.4;
    st.gyro = [Math.sin(t) * 40, 25, 0];
    fusion.t = Math.max(fusion.t, 1.1);
    fuse([Math.sin(t) * 40, 0, -25], [0, 0, 1], 0.004);
  }, 4);
}

buildController();
if (mode === "demo") demo();
else if (mode === "bridge" || mode === "remote") connectBridge();
else if (mode === "webhid") startWebHid();
requestAnimationFrame(frame);
