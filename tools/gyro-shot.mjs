// One screenshot of the Gyroscope tab (live controller via the bridge, or ?demo).
import { chromium } from "playwright";
const [url, out, wait = "2500"] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.PW_CHROME });
const p = await b.newPage({ viewport: { width: 1100, height: 900 } });
p.on("pageerror", (e) => console.log("pageerror:", e.message));
await p.goto(url);
await p.click(".tab[data-tab=gyro]");
await p.waitForTimeout(Number(wait));
console.log(JSON.stringify(await p.evaluate(() => ({ active, a: st.accel.map((v) => +v.toFixed(2)) }))));
await p.screenshot({ path: out });
await b.close();
