# Steam Controller Tester (2026)

Test the new **Valve Steam Controller (2026)** in your browser: buttons, sticks, stick drift, trackpads, gyroscope and vibration.

**▶ Try it online: https://clemboubou.github.io/steam-controller-tester/**

![Preview](docs/preview.png)

*Preview in demo mode (`?demo`), with simulated data.*

## Why a dedicated tester?

The Steam Controller is not a regular gamepad. The browser's Gamepad API sees none of its trackpads, touch sensors, back buttons or gyroscope, and most of the time it does not see the controller at all.

This tester reads the controller's raw HID reports instead, so you get every input.

## What you can test

| Tab | What it shows |
| --- | --- |
| Buttons & sticks | Every button on a diagram of the controller, including the L4, L5, R4 and R5 back buttons, stick and grip touch sensors, and analog triggers |
| Stick drift | Offset at rest, measured only while your thumb is off the stick (capacitive sensor), with a ×5 zoom |
| Trackpads | Touch position, trail, pressure and click |
| Gyroscope | A 3D controller that follows your movements, plus speeds in °/s |
| Vibration | Both rumble motors, and tick, click, pulse and tone haptics on each trackpad |
| Raw data | HID interfaces, report rate, pressed buttons and raw bytes |

## Use it online (Chrome, Edge, Opera)

1. Open https://clemboubou.github.io/steam-controller-tester/ in **Chrome, Edge or Opera on a computer**.
2. Plug in the Puck or the USB-C cable.
3. Click **Connect controller**, pick your Steam Controller, then click **Connect**.
4. Turn the controller on with the Steam button.

Nothing to install. The page uses [WebHID](https://developer.mozilla.org/en-US/docs/Web/API/WebHID_API), which only Chromium-based desktop browsers support. Your browser remembers the permission for next time.

## Run it locally (any browser)

For **Firefox, Safari** or any other browser, run the small local bridge. It reads the controller with [node-hid](https://github.com/node-hid/node-hid) and streams it to the page over WebSocket.

You need [Node.js](https://nodejs.org) 18 or newer.

```
git clone https://github.com/Clemboubou/steam-controller-tester.git
cd steam-controller-tester
npm install --omit=dev
npm start
```

On Windows, you can also double-click `Start.bat`. The page opens at http://127.0.0.1:8765.

While the helper runs, the online page also works in Firefox and Safari: it connects to the helper automatically.

The bridge only listens on `127.0.0.1` and refuses WebSocket connections from other websites.

## Supported hardware

| Connection | VID:PID | Status |
| --- | --- | --- |
| Puck (wireless dongle) | `28DE:1304` | Tested on Windows 11: online in Chromium, and in Firefox through the local helper |
| USB-C cable | `28DE:1302` | Supported, not tested yet |
| Nereid dongle | `28DE:1305` | Supported, not tested yet |
| Bluetooth | `28DE:1303` | Supported if your OS exposes it as a HID device, not tested yet |

The original 2015 Steam Controller is not supported.

## Platforms

- **Windows:** works out of the box. Steam can stay open: the tester reads the controller alongside it.
- **macOS:** should work out of the box (not tested yet).
- **Linux:** your user needs access to `hidraw`. If Steam is installed, its udev rules usually cover it. Otherwise, install the rule in [`linux/70-steam-controller.rules`](linux/70-steam-controller.rules):

  ```
  sudo cp linux/70-steam-controller.rules /etc/udev/rules.d/
  sudo udevadm control --reload && sudo udevadm trigger
  ```

If nothing moves, quit Steam completely and try again.

## How it works

The protocol comes from Valve's own driver in SDL ([`SDL_hidapi_steam_triton.c`](https://github.com/libsdl-org/SDL/blob/main/src/joystick/hidapi/SDL_hidapi_steam_triton.c) and [`controller_structs.h`](https://github.com/libsdl-org/SDL/blob/main/src/joystick/hidapi/steam/controller_structs.h)).

- **Lizard mode:** every 2 seconds, the tester sends feature report `0x87`. It turns off the keyboard and mouse emulation and enables raw gyroscope data. When the tester stops, the controller switches lizard mode back on by itself.
- **Controller state:** reports `0x42`, `0x45` and `0x47`, about 260 per second. They carry the 32-bit button mask, triggers, sticks, trackpads with pressure, accelerometer and gyroscope.
- **Battery:** report `0x43`.
- **Rumble:** output report `0x80`, resent every 40 ms because the controller stops on its own after about 50 ms.
- **Trackpad haptics:** output reports `0x81` to `0x83`.

On the Puck, each of the four controller slots is a separate HID interface. The tester opens all of them and follows the one that streams data.

## Development

- `?demo` shows the interface with simulated data, without a controller.
- `?webhid` forces WebHID mode when the page is served by the local bridge.
- `tools/` holds the scripts used during development: a HID probe, a report dump and screenshot helpers.

## Credits

- Controller artwork: [sc-controller-cc](https://github.com/Patola/sc-controller-cc) (`images/controller-images/sc2.svg`, GPL-2.0), colors adapted.
- Icons: [Lucide](https://lucide.dev) (ISC license).
- Protocol: [SDL](https://github.com/libsdl-org/SDL) (zlib license).

## License

GPL-2.0, because of the artwork taken from sc-controller. See [LICENSE](LICENSE).

This project is not affiliated with or endorsed by Valve. "Steam" and "Steam Controller" are trademarks of Valve Corporation.
