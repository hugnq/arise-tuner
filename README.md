# ARISE Test Platform

The standalone desktop build contains the same Tune, live SysId and safe-step commands, LUT and session tools, simulation, and native Panels configuration controls as the Robot Controller's Arise dashboard.

On this PC, the Android Studio project uses a Windows directory junction from `TeamCode/src/main/assets/web/arise` to this folder. Editing either path updates the same dashboard source immediately. Build and install the Android APK to update the dashboard served by the Control Hub.

## Run locally in VS Code

You need Node.js 18 or later. There are no dependencies to install.

1. Open this folder in Visual Studio Code.
2. Press **F5** (**Run Arise Test Platform**). It starts the local server and opens <http://127.0.0.1:5173/?connect=1>, which connects to the Control Hub automatically.

Or run `npm start` (same as `npm run dev`) in the terminal and open a page yourself:

- <http://127.0.0.1:5173/?connect=1> connects automatically.
- <http://127.0.0.1:5173/> waits for you to click **Connect**.

To use a different port, set the `ARISE_PORT` environment variable. Always use the same address: the browser keeps saved data separately for each host and port, so `localhost` and `127.0.0.1` don't share it.

## Connect to the robot

1. Install the current Robot Controller app from ARISE-Biobuzz on the Control Hub.
2. Connect the computer to the Control Hub's Wi-Fi. The computer may lose internet access while connected.
3. Press **F5** in VS Code. The status changes to **Panels connected**. If the hub isn't reachable, the page shows **Connection lost** and keeps retrying.
4. On the Driver Station, select **Combined Mechanism Testing**, then press INIT and START.

The default address is `192.168.43.1:8001`. To use another one, click **Disconnect**, edit the address and click **Connect**; the page remembers it.

Live configuration and telemetry use the hub's Panels WebSocket on port 8002. The local server only serves the web page.

Connecting only reads from the robot. It never starts an OpMode, enables a mechanism or writes configuration. If master was already enabled elsewhere, vision LUT tracking sends setpoints from this page only after you take control here, for example with **Enable master**.

### "Telemetry version not supported"

The hub is sending a telemetry version this dashboard doesn't understand, so live data is ignored. The banner shows the received and expected versions and disappears when supported telemetry arrives. Update the dashboard or the robot app so they match. The expected version is `TELEMETRY_VERSION` in `js/panels-bridge.js`; the robot sets its version in `CombinedMechanismTesting.java`.

Emergency stop still works while this warning is shown, as long as Panels is connected.

## On-robot checklist

Raise the robot so nothing can drive or hit anything, remove game pieces, keep hands clear, and have someone ready at Driver Station STOP. Stop at the first failed step.

1. **Connect.** With no OpMode running, press F5. The status shows **Panels connected**, and nothing starts or moves.
2. **Telemetry.** Press INIT, then START on the Driver Station. The loop time and battery values update, there is no version warning, and master is still off.
3. **Config write.** Leave master off. Open **3 Gains**, note kP, change it slightly and click **Apply Gains**. Reload the page and check that the new kP is shown, then restore the old value and apply again.
4. **Emergency stop.** Click **Enable master**; the status shows **Arise watchdog active**. In **2 Tune**, choose **Manual Tune** and 0 balls, set a low target velocity and click **Run Shooter Test**. Press **Space**. The shooter loses power and the status shows **Emergency stop**. Click **Clear E-Stop**; nothing restarts.
5. **Page close.** Open native Panels (**Panels ↗**) in a second tab and leave it open, so the watchdog is tested and not just the lost connection. Enable master and run the shooter slowly again, then close the dashboard tab. The shooter loses power within about 2 seconds and the Driver Station telemetry shows the Arise timeout. Reopen the dashboard: master is off and nothing restarts.

The flywheel may coast after power is cut.

## Saved LUTs and snapshots

The browser saves lookup tables (LUTs) and snapshots separately on each device and for each address. Data saved on the phone at `http://192.168.43.1:8001/arise` is not on the laptop, and not at `http://127.0.0.1:5173`.

**Export data** and **Import data** sit next to **Save Snapshot** on the main page. Export works at any time, without a robot.

| In the backup file | Not in the file |
| --- | --- |
| All snapshots, robot LUT, simulation LUT | Hub address, theme, graph, header, sidebar and ball-count preferences, selected tab; old loadout profiles from `tune.js`, which this dashboard doesn't use |

### What import does

- It checks the whole file first and shows what will change. Nothing is saved until you click **Import**.
- Snapshots are added to yours. Identical ones are skipped. If an id matches but the content differs, yours stays and the other is added as a copy named "(imported)".
- A LUT is one calibrated curve, so rows are never mixed. If yours differs, it is kept unless you tick **Replace my … LUT**. Export first if you may want the old one back.
- If the browser's storage is full, nothing is imported.
- It only changes browser storage and never sends anything to the robot. It is refused while this page controls the robot: click **Disable master** first. An imported robot LUT is used the next time you enable master with vision LUT tracking on, so check it first.

### Move data from the hub page to the new address

Do this before removing the dashboard from the Robot Controller app. Don't clear site data, and use the same browser and exactly the same address as before, because the old data is visible only there. Private tabs don't keep it.

1. With this version checked out in this folder, build the Robot Controller app in Android Studio and install it on the Control Hub. The junction described above packs this folder into the app, which puts the export button on the hub page. Updating the app doesn't touch data in your browsers.
2. On **each** device, join the hub's Wi-Fi and open the old address, normally `http://192.168.43.1:8001/arise`. Reload if the export button is missing.
3. Check that the number next to **Save Snapshot** looks right, click **Export data**, and find the `arise-backup-….json` file in your downloads.
4. Copy the phone's file to the laptop, for example by USB.
5. On the laptop, open <http://127.0.0.1:5173/>, click **Import data**, and import each file. If the phone and laptop have different LUTs, only one of each kind can be kept, so decide which before ticking **Replace**.
6. Reload the page and check the snapshot count. Keep the backup files.

## Offline simulation

Click **Simulation: OFF** to enable the simulator, or open [the simulator directly](http://127.0.0.1:5173/?mode=sim). Simulation runs independently of the Control Hub.

## Regression test

Run `npm test` to verify the native Panels transport, telemetry, version warning, reconnect, LUT and backup behavior. It uses a fake connection and never contacts a robot.

