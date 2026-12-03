// Opens the online page in Playwright's Firefox and reports whether it reaches the local bridge.
import { firefox } from "playwright";
const [url, out] = process.argv.slice(2);
const b = await firefox.launch();
const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
p.on("pageerror", (e) => console.log("pageerror:", e.message));
p.on("console", (m) => console.log("console:", m.type(), m.text()));
await p.goto(url);
await p.waitForTimeout(5000);
console.log(JSON.stringify(await p.evaluate(() => ({ mode, connected, active, rate, hasHid: "hid" in navigator, status: document.getElementById("statusText").textContent }))));
await p.screenshot({ path: out });
await b.close();
