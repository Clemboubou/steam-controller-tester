import { chromium } from "playwright";
const [base, outDir] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.PW_CHROME });
const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
p.on("console", (m) => (m.type() === "error" || m.type() === "warning") && console.log("console:", m.text()));
p.on("pageerror", (e) => console.log("pageerror:", e.message));
await p.goto(base);
await p.waitForTimeout(1500);
for (const t of ["buttons", "drift", "pads", "gyro", "haptics", "raw"]) {
  await p.click(`.tab[data-tab=${t}]`);
  await p.waitForTimeout(t === "drift" ? 2500 : 800);
  await p.screenshot({ path: `${outDir}/${t}.png` });
}
await b.close();
