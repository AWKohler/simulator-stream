import os from 'node:os';
import { WebSocket } from 'ws';
import {
  CAMERA_FRAME_VERSION,
  ControllerToHost,
  type HostKind,
  type HostToController,
  type ResourceReport,
  safeParse,
} from '@sim/shared';
import { log, warn, err } from './log.js';

// A connection can be dead for minutes before anyone notices.
const KEEP_RESULT_MS = 15 * 60_000;

export interface ControllerClientOptions {
  url: string;
  hostId: string;
  hostToken: string;
  slots: number;
  /** Isolation posture broadcast to the orchestrator. Defaults to 'bare-metal'
   * so the controller can keep older agents off tenant traffic by default. */
  kind?: HostKind;
  reconnectMs?: number;
  pingMs?: number;
}

export interface ControllerHandlers {
  onCommand: (cmd: ControllerToHostCmd) => void;
  /** A reverse-channel webcam frame for the injected camera shim. */
  onCameraFrame?: (sessionId: string, timestampMs: number, jpeg: Buffer) => void;
}

export type ControllerToHostCmd = ReturnType<typeof ControllerToHost.parse>;

export class ControllerClient {
  private ws: WebSocket | null = null;
  private opts: Required<ControllerClientOptions>;
  private handlers: ControllerHandlers;
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private getActiveSessions: () => string[];
  private closed = false;
  /** Device and App Store builds, with the result once there is one. */
  private builds = new Map<string, HostToController | null>();

  constructor(
    opts: ControllerClientOptions,
    handlers: ControllerHandlers,
    getActiveSessions: () => string[],
  ) {
    this.opts = {
      reconnectMs: 2000,
      pingMs: 30_000,
      kind: 'bare-metal',
      ...opts,
    };
    this.handlers = handlers;
    this.getActiveSessions = getActiveSessions;
  }

  start(): void {
    this.connect();
  }

  close(): void {
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  private connect(): void {
    if (this.closed) return;
    log(`Connecting to controller @ ${this.opts.url}`);
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;

    ws.on('open', () => {
      log('Controller WS open');
      this.send({
        type: 'hello',
        hostId: this.opts.hostId,
        hostToken: this.opts.hostToken,
        builds: [...this.builds.keys()],
        capacity: {
          slots: this.opts.slots,
          deviceModels: ['iPhone-16-Pro', 'iPad-Pro'],
          kind: this.opts.kind,
        },
        resources: collectResources(),
      });
      for (const result of this.builds.values()) if (result) this.send(result);

      // Heartbeats keep cloudflared's WS idle timeout from killing the conn
      // and let the orchestrator notice us going dark.
      this.pingTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        this.send({
          type: 'heartbeat',
          activeSessions: this.getActiveSessions(),
          resources: collectResources(),
        });
      }, this.opts.pingMs / 6); // ~5s heartbeat
    });

    ws.on('message', (raw) => {
      const data = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      // Binary = a reverse-channel webcam frame for the camera shim. Layout:
      // [ver][reserved][sidLen:u16][timestampMs:u64][sessionId utf8][jpeg].
      if (Buffer.isBuffer(data) && data.length >= 12 && data[0] === CAMERA_FRAME_VERSION) {
        const sidLen = data.readUInt16BE(2);
        const timestampMs = Number(data.readBigUInt64BE(4));
        if (sidLen > 0 && data.length > 12 + sidLen) {
          const sessionId = data.subarray(12, 12 + sidLen).toString('utf8');
          const jpeg = data.subarray(12 + sidLen);
          this.handlers.onCameraFrame?.(sessionId, timestampMs, jpeg);
        }
        return;
      }
      const cmd = safeParse(ControllerToHost, data);
      if (!cmd) {
        warn('Invalid controller message');
        return;
      }
      if (cmd.type === 'ping') {
        this.send({ type: 'pong' });
        return;
      }
      try {
        this.handlers.onCommand(cmd);
      } catch (e) {
        err('onCommand handler threw:', (e as Error).message);
      }
    });

    ws.on('close', (code) => {
      log(`Controller WS closed (${code}); reconnecting in ${this.opts.reconnectMs}ms`);
      this.cleanupSocket();
      if (!this.closed) this.scheduleReconnect();
    });

    ws.on('error', (e) => {
      warn(`Controller WS error: ${(e as Error).message}`);
    });
  }

  private cleanupSocket(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.ws = null;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.opts.reconnectMs);
  }

  buildStarted(buildId: string): void {
    this.builds.set(buildId, null);
  }

  /** Sends how a build ended, and again after a reconnect: the first may be lost. */
  buildEnded(buildId: string, result: HostToController): void {
    this.builds.set(buildId, result);
    setTimeout(() => this.builds.delete(buildId), KEEP_RESULT_MS).unref();
    this.send(result);
  }

  send(msg: HostToController): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch (e) {
      warn(`Send failed: ${(e as Error).message}`);
    }
  }

  sendBinary(buf: Buffer): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(buf);
    } catch (e) {
      warn(`Binary send failed: ${(e as Error).message}`);
    }
  }
}

export function collectResources(): ResourceReport {
  const free = os.freemem();
  const total = os.totalmem();
  const load = os.loadavg()[0] ?? null;
  return {
    cpuPercent: null, // PoC: skipping per-core sampling
    memUsedMB: Math.round((total - free) / 1024 / 1024),
    memTotalMB: Math.round(total / 1024 / 1024),
    loadAvg1: load,
  };
}
