// ============================================================================
// js/protocol.js
// Bidirectional WebSocket Client • 150 ms Ping • 500 ms Deadman Watchdog
// Exponential Backoff Reconnect • Strict JSON Commands • Java Stub Generator
// ============================================================================

export const PING_INTERVAL_MS = 150;
export const WATCHDOG_TIMEOUT_MS = 500;
const BACKOFF_INITIAL_MS = 500;
const BACKOFF_MAX_MS = 8000;

export class RobotProtocolClient {
  constructor(callbacks = {}) {
    this.onTelemetry = callbacks.onTelemetry || (() => {});
    this.onHardware = callbacks.onHardware || (() => {});
    this.onStatusChange = callbacks.onStatusChange || (() => {});
    this.onLog = callbacks.onLog || (() => {});

    this.ws = null;
    this.hostPort = location.host;
    this.manualDisconnect = true;
    this.status = 'OFFLINE'; // 'OFFLINE' | 'CONNECTING' | 'ONLINE' | 'STALE'
    this.lastFrameRxTs = 0;
    this.connectedAtTs = 0;
    this.pingTimer = null;
    this.watchdogTimer = null;
    this.reconnectTimer = null;
    this.backoffMs = BACKOFF_INITIAL_MS;
    this.pendingMotionQueue = []; // explicitly cleared on link loss; never flushed stale
  }

  setStatus(nextStatus, detail = '') {
    if (this.status === nextStatus && !detail) return;
    this.status = nextStatus;
    this.onStatusChange(nextStatus, detail);
  }

  connect(hostPort) {
    if (hostPort) this.hostPort = hostPort.trim();
    this.manualDisconnect = false;
    this.backoffMs = BACKOFF_INITIAL_MS;
    this._clearTimers();
    this._openSocket();
  }

  disconnect() {
    this.manualDisconnect = true;
    this._clearTimers();
    this.pendingMotionQueue.length = 0;
    if (this.ws) {
      try { this.ws.close(1000, 'User disconnect'); } catch (_) { /* ignore */ }
      this.ws = null;
    }
    this.setStatus('OFFLINE', 'Disconnected');
    this.onLog('WebSocket disconnected by user.');
  }

  _openSocket() {
    if (this.ws) {
      try { this.ws.close(); } catch (_) { /* ignore */ }
      this.ws = null;
    }
    const cleanHost = this.hostPort.replace(/^wss?:\/\//i, '').replace(/\/+$/, '');
    const proto = (location.protocol === 'https:') ? 'wss' : 'ws';
    const url = `${proto}://${cleanHost}`;

    this.setStatus('CONNECTING', `Connecting ${cleanHost}…`);
    let sock;
    try {
      sock = new WebSocket(url);
    } catch (err) {
      this.onLog(`WebSocket URL error: ${err.message}`);
      this._scheduleReconnect();
      return;
    }

    this.ws = sock;
    sock.onopen = () => {
      if (this.ws !== sock) return;
      this.backoffMs = BACKOFF_INITIAL_MS;
      this.connectedAtTs = performance.now();
      this.lastFrameRxTs = performance.now();
      // Never flush stale commands from prior session
      this.pendingMotionQueue.length = 0;
      this.setStatus('ONLINE', 'Connected');
      this.onLog(`WebSocket connected to ${url}`);
      this._startHeartbeatAndWatchdog();
      this.sendScanHardware();
    };

    sock.onmessage = (ev) => {
      if (this.ws !== sock) return;
      this._handleMessage(ev.data);
    };

    sock.onerror = () => {
      // onclose handles backoff
    };

    sock.onclose = () => {
      if (this.ws !== sock) return;
      this.ws = null;
      this._stopHeartbeatAndWatchdog();
      this.pendingMotionQueue.length = 0;
      if (this.manualDisconnect) {
        this.setStatus('OFFLINE', 'Offline');
      } else {
        this.setStatus('STALE', 'Link lost — reconnecting…');
        this._scheduleReconnect();
      }
    };
  }

  _handleMessage(raw) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch (_) {
      return;
    }

    // Compact Robot -> Web 15-element telemetry array:
    // [timestampMs, targetVel, velL, velR, motorPower, currL, currR, battV,
    //  tagId, distM, txDeg, rollDeg, pollenCount, opponentNectarDetected, controlModeId]
    if (Array.isArray(data) && data.length >= 15) {
      this.lastFrameRxTs = performance.now();
      if (this.status === 'STALE') {
        this.setStatus('ONLINE', 'Link recovered');
      }
      this.onTelemetry({
        timestampMs: Number(data[0]) || performance.now(),
        targetVel: Number(data[1]) || 0,
        velL: Number(data[2]) || 0,
        velR: Number(data[3]) || 0,
        motorPower: Number(data[4]) || 0,
        currL: Number(data[5]) || 0,
        currR: Number(data[6]) || 0,
        battV: Number(data[7]) || 0,
        tagId: Number(data[8]) || 0,
        distM: Number(data[9]) || 0,
        txDeg: Number(data[10]) || 0,
        rollDeg: Number(data[11]) || 0,
        pollenCount: Number(data[12]) || 0,
        opponentNectarDetected: Boolean(data[13]),
        controlModeId: Number(data[14]) || 0
      });
      return;
    }

    // Hardware discovery response object
    if (data && typeof data === 'object' && (data.type === 'HARDWARE' || Array.isArray(data.motors) || Array.isArray(data.servos))) {
      this.lastFrameRxTs = performance.now();
      this.onHardware({
        motors: Array.isArray(data.motors) ? data.motors : [],
        servos: Array.isArray(data.servos) ? data.servos : []
      });
    }
  }

  _startHeartbeatAndWatchdog() {
    this._stopHeartbeatAndWatchdog();
    // 150 ms PING heartbeat so Control Hub can run 500 ms Deadman Switch
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._sendRaw({ cmd: 'PING', ts: Date.now() });
      }
    }, PING_INTERVAL_MS);

    // 500 ms telemetry RX watchdog
    this.watchdogTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const silenceMs = performance.now() - this.lastFrameRxTs;
      if (silenceMs > WATCHDOG_TIMEOUT_MS) {
        if (this.status !== 'STALE') {
          this.pendingMotionQueue.length = 0;
          this.setStatus('STALE', `No telemetry for ${Math.round(silenceMs)} ms`);
          this.onLog(`WATCHDOG: Telemetry stale (${Math.round(silenceMs)} ms) — locking motion & cycling socket.`);
          try { this.ws.close(4000, 'Telemetry Watchdog Timeout'); } catch (_) { /* ignore */ }
        }
      }
    }, 100);
  }

  _stopHeartbeatAndWatchdog() {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.watchdogTimer) { clearInterval(this.watchdogTimer); this.watchdogTimer = null; }
  }

  _scheduleReconnect() {
    if (this.manualDisconnect) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = this.backoffMs;
    this.backoffMs = Math.min(BACKOFF_MAX_MS, Math.round(this.backoffMs * 1.8));
    this.onLog(`Reconnect scheduled in ${(delay / 1000).toFixed(1)}s…`);
    this.reconnectTimer = setTimeout(() => {
      if (!this.manualDisconnect) this._openSocket();
    }, delay);
  }

  _clearTimers() {
    this._stopHeartbeatAndWatchdog();
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
  }

  _sendRaw(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch (_) {
      return false;
    }
  }

  isMotionAllowed() {
    return this.status === 'ONLINE' && this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  // --- Strict Web -> Robot Command Schema ---
  sendEstop() {
    this.pendingMotionQueue.length = 0;
    return this._sendRaw({ cmd: 'ESTOP' });
  }

  sendSetPidf({ mode, voltageComp, gains }) {
    if (!this.isMotionAllowed()) return false;
    return this._sendRaw({
      cmd: 'SET_PIDF',
      mode,
      voltageComp: Boolean(voltageComp),
      gains: {
        kS: Number(gains.kS) || 0,
        kV: Number(gains.kV) || 0,
        kA: Number(gains.kA) || 0,
        kP: Number(gains.kP) || 0,
        kI: Number(gains.kI) || 0,
        kD: Number(gains.kD) || 0,
        kF: Number(gains.kF) || 0,
        iZone: Number(gains.iZone) || 0
      }
    });
  }

  sendSetpoints({ targetVel, hoodDeg, turretDeg, intakePower, transferPower }) {
    if (!this.isMotionAllowed()) return false;
    return this._sendRaw({
      cmd: 'SET_SETPOINTS',
      targetVel: Number(targetVel) || 0,
      hoodDeg: Number(hoodDeg) || 0,
      turretDeg: Number(turretDeg) || 0,
      intakePower: Number(intakePower) || 0,
      transferPower: Number(transferPower) || 0
    });
  }

  sendFireBurst(count) {
    if (!this.isMotionAllowed()) return false;
    return this._sendRaw({
      cmd: 'FIRE_BURST',
      count: Math.max(1, Math.min(4, Math.round(count)))
    });
  }

  sendEjectIntake() {
    if (!this.isMotionAllowed()) return false;
    return this._sendRaw({ cmd: 'EJECT_INTAKE' });
  }

  sendScanHardware() {
    return this._sendRaw({ cmd: 'SCAN_HARDWARE' });
  }
}

// ============================================================================
// FTC CONTROL HUB JAVA WEBSOCKET PROTOCOL & DEADMAN WATCHDOG STUB GENERATOR
// ============================================================================
export function generateJavaWebSocketStub() {
  return `package org.firstinspires.ftc.teamcode.arise;

import com.qualcomm.robotcore.hardware.HardwareMap;
import com.qualcomm.robotcore.hardware.DcMotorEx;
import com.qualcomm.robotcore.hardware.Servo;
import com.qualcomm.robotcore.hardware.CRServo;
import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONArray;
import org.json.JSONObject;

import java.net.InetSocketAddress;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * ARISE 39081 — BIOBUZZ 2026-2027 WebSocket Server & 500ms Deadman Watchdog.
 * Add dependency in TeamCode/build.gradle:
 *   implementation 'org.java-websocket:Java-WebSocket:1.5.6'
 */
public class AriseWebSocketServer extends WebSocketServer {
    public static final long DEADMAN_TIMEOUT_MS = 500L;

    public interface CommandListener {
        void onEstop();
        void onSetPidf(String mode, boolean voltageComp, JSONObject gains);
        void onSetSetpoints(double targetVel, double hoodDeg, double turretDeg, double intakePower, double transferPower);
        void onFireBurst(int count);
        void onEjectIntake();
    }

    private final HardwareMap hardwareMap;
    private final CommandListener listener;
    private final AtomicLong lastPingMs = new AtomicLong(0L);
    private final AtomicBoolean deadmanTripped = new AtomicBoolean(true);

    public AriseWebSocketServer(int port, HardwareMap hardwareMap, CommandListener listener) {
        super(new InetSocketAddress(port));
        this.hardwareMap = hardwareMap;
        this.listener = listener;
        setReuseAddr(true);
    }

    @Override
    public void onOpen(WebSocket conn, ClientHandshake handshake) {
        lastPingMs.set(System.currentTimeMillis());
        deadmanTripped.set(false);
    }

    @Override
    public void onClose(WebSocket conn, int code, String reason, boolean remote) {
        if (getConnections().isEmpty()) {
            tripDeadman();
        }
    }

    @Override
    public void onError(WebSocket conn, Exception ex) {
        tripDeadman();
    }

    @Override
    public void onStart() {
        // Server listening on ws://<ControlHubIP>:<port>
    }

    @Override
    public void onMessage(WebSocket conn, String message) {
        try {
            JSONObject obj = new JSONObject(message);
            String cmd = obj.optString("cmd", "");
            switch (cmd) {
                case "PING":
                    lastPingMs.set(System.currentTimeMillis());
                    deadmanTripped.set(false);
                    break;
                case "ESTOP":
                    tripDeadman();
                    break;
                case "SET_PIDF":
                    listener.onSetPidf(
                        obj.optString("mode", "CUSTOM_SOFTWARE_PIDF"),
                        obj.optBoolean("voltageComp", true),
                        obj.optJSONObject("gains") != null ? obj.getJSONObject("gains") : new JSONObject()
                    );
                    break;
                case "SET_SETPOINTS":
                    listener.onSetSetpoints(
                        obj.optDouble("targetVel", 0.0),
                        obj.optDouble("hoodDeg", 42.5),
                        obj.optDouble("turretDeg", 0.0),
                        obj.optDouble("intakePower", 0.0),
                        obj.optDouble("transferPower", 0.0)
                    );
                    break;
                case "FIRE_BURST":
                    listener.onFireBurst(Math.max(1, Math.min(4, obj.optInt("count", 1))));
                    break;
                case "EJECT_INTAKE":
                    listener.onEjectIntake();
                    break;
                case "SCAN_HARDWARE":
                    sendHardwareMap(conn);
                    break;
                default:
                    break;
            }
        } catch (Exception ignored) { }
    }

    /** Call every OpMode loop iteration! Cuts all power if PING silence > 500ms. */
    public boolean checkDeadmanWatchdog() {
        if (getConnections().isEmpty() || (System.currentTimeMillis() - lastPingMs.get()) > DEADMAN_TIMEOUT_MS) {
            if (!deadmanTripped.getAndSet(true)) {
                listener.onEstop();
            }
            return true;
        }
        return false;
    }

    private void tripDeadman() {
        deadmanTripped.set(true);
        listener.onEstop();
    }

    /**
     * Broadcast compact 15-element JSON array at 50-100 Hz:
     * [timestampMs, targetVel, velL, velR, motorPower, currL, currR, battV,
     *  tagId, distM, txDeg, rollDeg, pollenCount, opponentNectarDetected, controlModeId]
     */
    public void broadcastTelemetry(
            long timestampMs, double targetVel, double velL, double velR,
            double motorPower, double currL, double currR, double battV,
            int tagId, double distM, double txDeg, double rollDeg,
            int pollenCount, boolean opponentNectarDetected, int controlModeId
    ) {
        if (getConnections().isEmpty()) return;
        String frame = "[" + timestampMs + "," + round2(targetVel) + "," + round2(velL) + "," + round2(velR)
                + "," + round3(motorPower) + "," + round2(currL) + "," + round2(currR) + "," + round2(battV)
                + "," + tagId + "," + round3(distM) + "," + round2(txDeg) + "," + round2(rollDeg)
                + "," + pollenCount + "," + (opponentNectarDetected ? 1 : 0) + "," + controlModeId + "]";
        broadcast(frame);
    }

    private void sendHardwareMap(WebSocket conn) {
        try {
            JSONObject resp = new JSONObject();
            resp.put("type", "HARDWARE");
            JSONArray motors = new JSONArray();
            hardwareMap.getAll(DcMotorEx.class).forEach(m -> {
                String name = hardwareMap.getNamesOf(m).iterator().next();
                motors.put(name);
            });
            JSONArray servos = new JSONArray();
            hardwareMap.getAll(Servo.class).forEach(s -> servos.put(hardwareMap.getNamesOf(s).iterator().next()));
            hardwareMap.getAll(CRServo.class).forEach(s -> servos.put(hardwareMap.getNamesOf(s).iterator().next()));
            resp.put("motors", motors);
            resp.put("servos", servos);
            conn.send(resp.toString());
        } catch (Exception ignored) { }
    }

    private static double round2(double v) { return Math.round(v * 100.0) / 100.0; }
    private static double round3(double v) { return Math.round(v * 1000.0) / 1000.0; }
}
`;
}

// Native transport for the robot page. The legacy simulator uses RobotProtocolClient.
export function connectPanels(receive, offline, host = location.host) {
  let delay = 500;
  let stopped = false;
  let reconnectTimer;
  let closeCurrent = () => {};
  function open() {
    if (stopped) return;
    const url = new URL(/^https?:\/\//i.test(host) ? host : 'http://' + host);
    url.pathname = '/';
    url.search = '';
    url.hash = '';
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.port = '8002';
    let socket, timer, ended = false;
    const openedAt = performance.now();
    let last = openedAt, snapshot = false;
    const pending = new Map();
    function retry() {
      if (ended) return;
      ended = true;
      clearInterval(timer);
      offline();
      socket?.close();
      if (!stopped) reconnectTimer = setTimeout(open, delay);
      delay = Math.min(8000, delay * 2);
    }
    closeCurrent = () => {
      if (ended) return;
      ended = true;
      clearInterval(timer);
      socket?.close();
    };
    function sendMessage(pluginID, messageID, data) {
      if (ended) return false;
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 8192) {
        retry();
        return false;
      }
      try {
        socket.send(JSON.stringify({pluginID, messageID, data}));
        if (messageID === 'updatedConfigurable') {
          for (const {id} of data) if (!pending.has(id)) pending.set(id,performance.now());
        }
        return true;
      } catch {
        retry();
        return false;
      }
    }
    const send = (pluginID, changes) => sendMessage(pluginID, 'updatedConfigurable', changes);
    try { socket = new WebSocket(url); } catch { retry(); return; }
    timer = setInterval(() => {
      const now = performance.now();
      if ((!snapshot && now - openedAt > 8000) || now - last > 8000 ||
          [...pending.values()].some(t => now - t > 3000)) retry();
    }, 200);
    socket.onmessage = event => {
      if (ended) return;
      let packet;
      try { packet = JSON.parse(event.data); } catch { return; }
      if (!packet?.messageID) return;
      last = performance.now();
      if (packet.messageID === 'configurables' && packet.data && typeof packet.data === 'object') {
        snapshot = true;
        pending.clear();
        delay = 500;
      }
      // OpModeControl sends its initial list/state independently of configuration order.
      if (packet.messageID === 'newConfigurables' && Array.isArray(packet.data)) {
        for (const {id} of packet.data) pending.delete(id);
        delay = 500;
      }
      receive(packet, send, retry, sendMessage);
    };
    socket.onerror = socket.onclose = retry;
  }
  open();
  return () => {
    stopped = true;
    clearTimeout(reconnectTimer);
    closeCurrent();
  };
}
