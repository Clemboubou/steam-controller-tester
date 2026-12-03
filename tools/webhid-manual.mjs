// Opens a visible Chromium on the WebHID page; a person clicks Connect and picks the
// controller. Logs the state once the controller streams, then closes.
import { chromium } from "playwright";
const [url, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.PW_CHROME, headless: false });
const p = await b.newPage({ viewport: null });
p.on("pageerror", (e) => console.log("pageerror:", e.message));
p.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
await p.goto(url);
const t0 = Date.now();
let res;
while (Date.now() - t0 < 120000) {
  await p.waitForTimeout(1000);
  res = await p.evaluate(() => ({ mode, active, rate, devicesInfo, battery: st.battery, maxStick: Math.max(Math.abs(st.lx), Math.abs(st.ly), Math.abs(st.rx), Math.abs(st.ry)) }));
  if (res.active && res.rate > 50 && res.maxStick > 0.3) break;
}
await p.waitForTimeout(1500);
res = await p.evaluate(() => ({ mode, active, rate, devicesInfo, battery: st.battery, buttons: st.buttons }));
console.log(JSON.stringify(res));
await p.screenshot({ path: out });
await b.close();
