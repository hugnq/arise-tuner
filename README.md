# ARISE Test Platform

The standalone desktop build contains the same Tune, live SysId and safe-step commands, LUT and session tools, simulation, and native Panels configuration controls as the Robot Controller's Arise dashboard.

On this PC, the Android Studio project uses a Windows directory junction from `TeamCode/src/main/assets/web/arise` to this folder. Editing either path updates the same dashboard source immediately. Build and install the Android APK to update the dashboard served by the Control Hub.

## Run locally in VS Code

1. Open this folder in Visual Studio Code.
2. Open the integrated terminal and run `npm run dev` (Node.js 18 or later). No dependency installation is required.
3. Open [the dashboard](http://127.0.0.1:5173/).

Alternatively, press **F5** and select **Run Arise Test Platform**. The VS Code configuration launches the local server and opens the dashboard. To use a different port, set the ARISE_PORT environment variable.

## Connect to the robot

Connect the computer to the Control Hub's Wi-Fi, install the updated FTC APK, select **Combined Mechanism Testing**, and press INIT and START on the Driver Station. The default Control Hub address is 192.168.43.1:8001. Edit it if your Hub uses a different address, then click **Connect**.

Live configuration and telemetry use the Control Hub's native Panels WebSocket on port 8002. The local server only serves the web interface. A live robot connection requires the updated Robot Controller code from ARISE-Biobuzz.

## Offline simulation

Click **Simulation: OFF** to enable the simulator, or open [the simulator directly](http://127.0.0.1:5173/?mode=sim). Simulation runs independently of the Control Hub.

## Regression test

Run `npm test` to verify the native Panels transport, telemetry, reconnect and LUT behavior.

