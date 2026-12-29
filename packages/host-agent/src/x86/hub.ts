// x86sim's hub inside a session's VM: the phone's screen as H.264, and its
// touches, keys and buttons. One WebSocket, carried over the VM's vsock.
//
// Video packets: [kind u8][key u8][w u16 LE][h u16 LE][t µs u64 LE][Annex B].
// Kind 1 is the screen (on a Duo the inner one), 17 a Duo's outer screen.
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { DuoDisplay } from '@sim/shared';
import { connectGuest, HUB_PORT, runInGuest } from './vm.js';

const HEADER = 14;
const KIND_H264 = 1;
const KIND_OUTER = 16;
/** Far above what the encoder makes (a few Mbit/s); a VM past it is hostile. */
const MAX_PACKET = 4 * 1024 * 1024;
const MAX_BYTES_PER_SECOND = 12 * 1024 * 1024;

export interface HubVideo {
  display: DuoDisplay;
  keyframe: boolean;
  width: number;
  height: number;
  data: Buffer;
}

export interface HubState {
  /** Fold angle of a Duo, degrees. */
  hinge: number | null;
  innerActive: boolean;
  running: boolean;
}

export interface HubOptions {
  duo: boolean;
  /** Stream widths in pixels (the hub rounds down to a multiple of 16). */
  width: number;
  outerWidth: number;
  fps: number;
  /** 0–2: the encoder's bit budget. */
  quality: number;
}

interface HubEvents {
  video: [HubVideo];
  state: [HubState];
  close: [string];
}

export class Hub extends EventEmitter<HubEvents> {
  private bytes = 0;
  private meter: NodeJS.Timeout;
  private closed = false;

  private constructor(private readonly ws: WebSocket) {
    super();
    ws.on('message', (data, binary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]);
      this.bytes += buf.length;
      if (binary) this.onVideo(buf);
      else this.onText(buf);
    });
    ws.on('close', () => this.end('the phone closed the connection'));
    ws.on('error', (e) => this.end(e.message));
    this.meter = setInterval(() => {
      if (this.bytes > MAX_BYTES_PER_SECOND) this.end('the phone sent far too much');
      this.bytes = 0;
    }, 1000);
  }

  static async open(vsock: string, opts: HubOptions): Promise<Hub> {
    // The hub lets in only who holds a link it made.
    const link = await runInGuest(vsock, 'x86sim serve link --control --phone phone1 --ttl 7d', { timeoutMs: 20_000 });
    const token = /[?&]t=([A-Za-z0-9_-]{16,128})/.exec(link.out)?.[1];
    if (!token) throw new Error('the phone gave no control link');
    const socket = await connectGuest(vsock, HUB_PORT);
    const q = new URLSearchParams({
      codec: 'h264',
      w: String(opts.width),
      q: String(opts.quality),
      fps: String(opts.fps),
      t: token,
      ...(opts.duo ? { duo: '1', w2: String(opts.outerWidth) } : {}),
    });
    const ws = new WebSocket(`ws://127.0.0.1:${HUB_PORT}/ws/device-a64-phone1?${q}`, {
      // connectGuest hands it over paused, and http does not resume it itself.
      createConnection: () => {
        setImmediate(() => socket.resume());
        return socket;
      },
      maxPayload: MAX_PACKET,
      perMessageDeflate: false,
    } as ConstructorParameters<typeof WebSocket>[2]);
    const hub = new Hub(ws);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        hub.close();
        reject(new Error('the phone did not take the connection'));
      }, 10_000);
      const settle = (e?: Error): void => {
        clearTimeout(timer);
        if (e) reject(e);
        else resolve();
      };
      ws.once('open', () => settle());
      ws.once('error', settle);
      ws.once('close', () => settle(new Error('the phone refused the connection')));
    });
    return hub;
  }

  send(msg: Record<string, unknown>): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  requestKeyframe(display?: DuoDisplay): void {
    this.send(display === 'cover' ? { t: 'key-frame', s: 'outer' } : { t: 'key-frame' });
  }

  close(): void {
    this.end('');
  }

  private end(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.meter);
    this.ws.terminate();
    if (reason) this.emit('close', reason);
  }

  private onVideo(buf: Buffer): void {
    if (this.closed || buf.length <= HEADER) return;
    const kind = buf[0];
    if (kind !== KIND_H264 && kind !== KIND_H264 + KIND_OUTER) return;
    const width = buf.readUInt16LE(2);
    const height = buf.readUInt16LE(4);
    if (width < 16 || height < 16) return;
    this.emit('video', {
      display: kind === KIND_H264 ? 'inner' : 'cover',
      keyframe: buf[1] === 1,
      width,
      height,
      data: buf.subarray(HEADER),
    });
  }

  private onText(buf: Buffer): void {
    if (this.closed || buf.length > 64 * 1024) return;
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'state') {
      const hinge = typeof m.hinge === 'number' && Number.isFinite(m.hinge) ? Math.min(180, Math.max(0, m.hinge)) : null;
      this.emit('state', { hinge, innerActive: m.inner_active === true, running: m.running === true });
    } else if (m.t === 'expired' || m.t === 'revoked') {
      this.end('the control link ended');
    }
  }
}
