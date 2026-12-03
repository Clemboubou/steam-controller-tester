// Sonde lecture seule : ouvre les slots manette du Puck, coupe le lizard mode
// (ID_SET_SETTINGS_VALUES, comme SDL), écoute 4 s et résume ce qui arrive.
import HID from "node-hid";

const VID = 0x28de;
const slots = HID.devices().filter(
  (d) => d.vendorId === VID && d.usagePage === 0xff00 && d.usage === 0x0001
);

function lizardOff() {
  const buf = new Array(64).fill(0);
  buf[0] = 0x01; // report ID
  buf[1] = 0x87; // ID_SET_SETTINGS_VALUES
  buf[2] = 6; // 2 réglages x 3 octets
  buf[3] = 9; // SETTING_LIZARD_MODE
  buf[4] = 0; buf[5] = 0; // LIZARD_MODE_OFF
  buf[6] = 48; // SETTING_IMU_MODE
  buf[7] = 0x18; buf[8] = 0; // RAW_ACCEL | RAW_GYRO
  return buf;
}

const stats = {};
const opened = [];
for (const s of slots) {
  try {
    const dev = new HID.HID(s.path);
    opened.push(dev);
    const key = `MI_0${s.interface}`;
    stats[key] = { ids: {}, first: null, featureErr: null };
    dev.on("data", (d) => {
      const id = d[0];
      stats[key].ids[id.toString(16)] = (stats[key].ids[id.toString(16)] || 0) + 1;
      if ((id === 0x42 || id === 0x45 || id === 0x47) && !stats[key].first) {
        stats[key].first = { id: id.toString(16), len: d.length, hex: d.subarray(0, 46).toString("hex") };
      }
    });
    dev.on("error", (e) => (stats[key].readErr = String(e)));
    try {
      const n = dev.sendFeatureReport(lizardOff());
      stats[key].featureSent = n;
    } catch (e) {
      stats[key].featureErr = String(e);
    }
  } catch (e) {
    stats[`MI_0${s.interface}`] = { openErr: String(e) };
  }
}

setTimeout(() => {
  for (const d of opened) d.close();
  console.log(JSON.stringify(stats, null, 1));
  process.exit(0);
}, 4000);
