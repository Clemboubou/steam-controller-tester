// Screenshots the Gyroscope tab every 2 s while someone moves the controller.
import { chromium } from "playwright";
const [url, outDir, secs = "24"] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.PW_CHROME });
const p = await b.newPage({ viewport: { width: 1000, height: 760 } });
p.on("pageerror", (e) => console.log("pageerror:", e.message));
await p.goto(url);
await p.click(".tab[data-tab=gyro]");
await p.waitForTimeout(1500);
for (let i = 0; i < Number(secs) / 2; i++) {
  const info = await p.evaluate(() => ({ g: st.gyro.map((v) => Math.round(v)), a: st.accel.map((v) => +v.toFixed(2)), bias: fusion.bias.map((v) => +v.toFixed(2)) }));
  console.log(i * 2, JSON.stringify(info));
  await p.screenshot({ path: `${outDir}/g${String(i).padStart(2, "0")}.png`, clip: { x: 250, y: 330, width: 500, height: 330 } });
  await p.waitForTimeout(2000);
}
await b.close();
