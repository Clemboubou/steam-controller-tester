// Checks WebHID mode against a real controller. Needs the Chromium policy
// WebHidAllowDevicesForUrls so getDevices() returns the controller without the chooser.
import { chromium } from "playwright";
const [url, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.PW_CHROME, headless: false, args: ["--window-position=-2400,0"] });
const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
p.on("pageerror", (e) => console.log("pageerror:", e.message));
p.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
await p.goto(url);
await p.waitForTimeout(5000);
console.log(JSON.stringify(await p.evaluate(() => ({ mode, active, rate, devicesInfo, battery: st.battery, lx: st.lx, ly: st.ly, hasHid: "hid" in navigator }))));
await p.screenshot({ path: out });
await b.close();
