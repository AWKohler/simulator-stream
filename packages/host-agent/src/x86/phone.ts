// One phone in its VM, spoken to in the terms of our protocol: its video as
// our streams, our inputs as its touches. Coordinates and pictures are the
// screen's own framebuffer, as on a Mac host, so clients need not know which
// kind of host they are on.
import type { Duplex } from 'node:stream';
import {
  DUO_DISPLAYS,
  MAX_GESTURE_MS,
  type DeviceOrientation,
  type DuoDisplay,
  type DuoState,
  type Input,
  type Orientation,
} from '@sim/shared';
import { hidCodeForKey } from '../idb.js';
import { log, warn } from '../log.js';
import { sleep } from '../util.js';
import { Hub, type HubVideo } from './hub.js';
import { openInputLine } from './vm.js';

const envInt = (name: string, fallback: number): number => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Drawing is the costly part here, not encoding; these sizes are about two
// pixels per point of a phone shown at its natural size.
const IPHONE_WIDTH = envInt('SIM_X86_IPHONE_WIDTH', 880);
const DUO_INNER_WIDTH = envInt('SIM_X86_DUO_INNER_WIDTH', 1280);
const DUO_COVER_WIDTH = envInt('SIM_X86_DUO_COVER_WIDTH', 880);
const FPS = envInt('SIM_X86_FPS', 60);
const QUALITY = Math.min(2, envInt('SIM_X86_QUALITY', 2));
/** The encoder sends keyframes only when asked. A still screen sends nothing
 * else, so this is how long a viewer who joins or loses its decoder waits. */
const KEYFRAME_MS = envInt('SIM_X86_KEYFRAME_MS', 2000);

/** The screens' own pixels and points: what clients are told. */
export const IPHONE_SCREEN = { width: 1206, height: 2622, scale: 3 };
export const DUO_SCREENS: Record<DuoDisplay, { width: number; height: number; scale: number }> = {
  cover: { width: 1398, height: 2034, scale: 3 },
  inner: { width: 2007, height: 2853, scale: 3 },
};

/** A finger left down by a client that went away is lifted after this long. */
const TOUCH_IDLE_MS = 8_000;
const WHEEL_IDLE_MS = 140;
const MAX_QUEUED_GESTURES = 24;
const HINGE_DEGREES_PER_SECOND = 420;
const HINGE_MIN_MS = 60;
/** How often a hinge being dragged is given its next target. */
const HINGE_INTERVAL_MS = 40;
const STATE_INTERVAL_MS = 33;
/** The phone reports its hinge some time after the fact: for this long after a
 * move, what it says is older than what it was told. */
const HINGE_REPORT_LAG_MS = 1500;

const PHONE_ORIENTATION: Record<DeviceOrientation, string> = {
  portrait: 'portrait',
  'portrait-upside-down': 'portraitUpsideDown',
  'landscape-left': 'landscapeLeft',
  'landscape-right': 'landscapeRight',
};
/** Clients turn a landscape picture a quarter turn counter-clockwise, so the
 * app has to be drawn with its top along the framebuffer's right edge. */
const IPHONE_LANDSCAPE = process.env.SIM_X86_LANDSCAPE ?? 'landscapeLeft';

export interface VideoConfig {
  codec: 'h264';
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  format: 'annexb';
}

export interface PhoneEvents {
  onVideoConfig: (config: VideoConfig, display?: DuoDisplay) => void;
  onVideo: (chunk: { timestampMs: number; keyframe: boolean; data: Buffer }, display?: DuoDisplay) => void;
  onDuoState: (state: DuoState) => void;
  /** The phone is gone and did not come back. */
  onFatal: (message: string) => void;
}

interface Finger {
  x: number;
  y: number;
}

interface Glass {
  fingers: Map<number, Finger>;
  /** What the phone has been told is down. */
  down: 'none' | 'one' | 'two';
  idle: NodeJS.Timeout | null;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export class Phone {
  private hub: Hub | null = null;
  private closed = false;
  private ready = false;
  private keyframeTimer: NodeJS.Timeout | null = null;
  private readonly sizes = new Map<DuoDisplay, string>();
  private readonly started = new Set<DuoDisplay>();
  private readonly glass: Record<DuoDisplay, Glass> = {
    cover: { fingers: new Map(), down: 'none', idle: null },
    inner: { fingers: new Map(), down: 'none', idle: null },
  };
  private gestures: Promise<void> = Promise.resolve();
  private gesturesQueued = 0;
  private wheelTimer: NodeJS.Timeout | null = null;
  // The phone's input socket. A hinge move holds its line until it is done and
  // is cut short by a command on another, hence two, used in turn.
  private lines: Duplex[] = [];
  private nextLine = 0;
  private hinge = { from: 180, to: 180, at: 0, ms: 0 };
  private hingeWanted: { angle: number; instant: boolean } | null = null;
  private hingeTimer: NodeJS.Timeout | null = null;
  private innerLit = true;
  private held: DeviceOrientation = 'portrait';
  private stateTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly vsock: string,
    private readonly duo: boolean,
    private readonly events: PhoneEvents,
  ) {}

  /** Connects and resolves once every screen has sent a first picture. */
  async start(timeoutMs = 45_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      this.assertOpen();
      try {
        await this.connect();
        break;
      } catch (e) {
        if (Date.now() > deadline) throw new Error(`The phone did not answer: ${(e as Error).message}`);
        await sleep(300);
      }
    }
    this.lines = [await openInputLine(this.vsock), await openInputLine(this.vsock)];
    for (const l of this.lines) l.on('error', () => undefined);
    this.assertOpen();
    while (this.started.size < (this.duo ? 2 : 1)) {
      this.assertOpen();
      if (Date.now() > deadline) throw new Error('The phone sent no picture.');
      this.requestKeyframes();
      await sleep(250);
    }
    this.ready = true;
    this.keyframeTimer = setInterval(() => this.requestKeyframes(), KEYFRAME_MS);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Session ended while the phone was starting.');
  }

  private async connect(): Promise<void> {
    const hub = await Hub.open(this.vsock, {
      duo: this.duo,
      width: this.duo ? DUO_INNER_WIDTH : IPHONE_WIDTH,
      outerWidth: DUO_COVER_WIDTH,
      fps: FPS,
      quality: QUALITY,
    });
    if (this.closed) return hub.close();
    this.hub = hub;
    this.sizes.clear();
    hub.on('video', (v) => this.onVideo(v));
    hub.on('state', (s) => {
      if (!this.duo) return;
      const changed = s.innerActive !== this.innerLit;
      this.innerLit = s.innerActive;
      const settled = !this.hingeMoving() && Date.now() - this.hinge.at > this.hinge.ms + HINGE_REPORT_LAG_MS;
      if (s.hinge !== null && settled && Math.abs(s.hinge - this.hingeAngle()) > 0.5) {
        this.hinge = { from: s.hinge, to: s.hinge, at: 0, ms: 0 };
        this.scheduleState();
      } else if (changed) this.scheduleState();
    });
    hub.on('close', (reason) => {
      if (this.closed || this.hub !== hub) return;
      this.hub = null;
      void this.reconnect(reason);
    });
  }

  /** A phone under heavy load may drop its viewer once; a dead one stays away. */
  private async reconnect(reason: string): Promise<void> {
    warn(`phone connection lost (${reason}); reconnecting`);
    for (let i = 0; i < 5 && !this.closed; i++) {
      await sleep(400 * (i + 1));
      try {
        await this.connect();
        return this.requestKeyframes();
      } catch {
        /* try again */
      }
    }
    if (!this.closed) this.events.onFatal('The simulated phone stopped.');
  }

  private requestKeyframes(): void {
    this.hub?.requestKeyframe();
    if (this.duo) this.hub?.requestKeyframe('cover');
  }

  private onVideo(v: HubVideo): void {
    if (this.closed) return;
    const display = this.duo ? v.display : undefined;
    if (!this.duo && v.display !== 'inner') return;
    const size = `${v.width}x${v.height}`;
    if (this.sizes.get(v.display) !== size) {
      if (!v.keyframe) return;
      this.sizes.set(v.display, size);
      this.events.onVideoConfig(
        { codec: 'h264', width: v.width, height: v.height, fps: FPS, bitrate: 4_000_000, format: 'annexb' },
        display,
      );
    }
    this.started.add(v.display);
    this.events.onVideo({ timestampMs: Date.now(), keyframe: v.keyframe, data: v.data }, display);
  }

  // ── Duo state ──────────────────────────────────────────────────────────────

  private hingeAngle(): number {
    const h = this.hinge;
    if (h.ms <= 0) return h.to;
    const t = Math.min(1, (Date.now() - h.at) / h.ms);
    return h.from + (h.to - h.from) * t;
  }

  private hingeMoving(): boolean {
    return this.hingeWanted !== null || (this.hinge.ms > 0 && Date.now() - this.hinge.at < this.hinge.ms);
  }

  duoState(): DuoState | null {
    if (!this.duo || !this.ready) return null;
    return {
      hingeAngle: Math.round(this.hingeAngle() * 10) / 10,
      hingeMoving: this.hingeMoving(),
      orientation: this.held,
      cover: { ...DUO_SCREENS.cover, lit: !this.innerLit },
      inner: { ...DUO_SCREENS.inner, lit: this.innerLit },
    };
  }

  private scheduleState(): void {
    if (this.stateTimer || this.closed) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      const state = this.duoState();
      if (state) this.events.onDuoState(state);
      if (state?.hingeMoving) this.scheduleState();
    }, STATE_INTERVAL_MS);
  }

  private line(command: string): void {
    const l = this.lines[this.nextLine];
    this.nextLine = (this.nextLine + 1) % Math.max(1, this.lines.length);
    if (l?.writable) l.write(`${command}\n`);
  }

  private setHinge(angle: number, instant: boolean): void {
    this.hingeWanted = { angle, instant };
    if (this.hingeTimer) return;
    const step = (): void => {
      this.hingeTimer = null;
      const want = this.hingeWanted;
      if (!want || this.closed) return;
      this.hingeWanted = null;
      const from = this.hingeAngle();
      const ms = want.instant ? 20 : Math.max(HINGE_MIN_MS, Math.round((Math.abs(want.angle - from) / HINGE_DEGREES_PER_SECOND) * 1000));
      this.hinge = { from, to: want.angle, at: Date.now(), ms };
      this.line(`hinge ${want.angle.toFixed(1)} ${ms}`);
      this.scheduleState();
      this.hingeTimer = setTimeout(step, HINGE_INTERVAL_MS);
    };
    step();
  }

  // ── Input ──────────────────────────────────────────────────────────────────

  /** iPhone only: the app turns; the picture stays the framebuffer's. */
  setOrientation(orientation: Orientation): void {
    if (!this.duo) this.line(`orientation ${orientation === 'landscape' ? IPHONE_LANDSCAPE : 'portrait'}`);
  }

  private displayFor(display: DuoDisplay | undefined): DuoDisplay {
    if (!this.duo) return 'inner';
    return display ?? (this.innerLit ? 'inner' : 'cover');
  }

  private screenName(display: DuoDisplay): Record<string, string> {
    return this.duo ? { s: display === 'cover' ? 'outer' : 'inner' } : {};
  }

  private touch(display: DuoDisplay, p: 'down' | 'move' | 'up', x: number, y: number): void {
    this.hub?.send({ t: 'touch', p, x: clamp01(x), y: clamp01(y), ...this.screenName(display) });
  }

  async handleInput(input: Input): Promise<void> {
    if (this.closed || !this.hub) return;
    switch (input.kind) {
      case 'hinge':
        if (this.duo) this.setHinge(input.angle, input.instant === true);
        break;
      case 'device_orientation':
        if (!this.duo || input.orientation === this.held) break;
        this.held = input.orientation;
        this.line(`orientation ${PHONE_ORIENTATION[input.orientation]}`);
        this.scheduleState();
        break;
      case 'touch':
        this.liveTouch(this.displayFor(input.display), input.phase, input.finger ?? 0, clamp01(input.normX), clamp01(input.normY));
        break;
      case 'tap': {
        const d = this.displayFor(input.display);
        await this.gesture(d, input.normX, input.normY, async () => {
          await sleep(Math.min(MAX_GESTURE_MS, input.durationMs ?? 60));
          return [input.normX, input.normY];
        });
        break;
      }
      case 'swipe': {
        const d = this.displayFor(input.display);
        const duration = Math.min(MAX_GESTURE_MS, Math.max(30, input.durationMs ?? 250));
        const steps = Math.max(4, Math.min(120, Math.round(duration / 16)));
        await this.gesture(d, input.startX, input.startY, async () => {
          for (let i = 1; i <= steps; i++) {
            await sleep(duration / steps);
            const t = i / steps;
            this.touch(d, 'move', input.startX + (input.endX - input.startX) * t, input.startY + (input.endY - input.startY) * t);
          }
          if (input.endHoldMs) await sleep(Math.min(1000, input.endHoldMs));
          return [input.endX, input.endY];
        });
        break;
      }
      case 'scroll':
        this.wheel(this.displayFor(input.display), input.normX, input.normY, input.deltaX, input.deltaY);
        break;
      case 'button': {
        const n = { home: 'home', lock: 'lock', volumeUp: 'volup', volumeDown: 'voldown' }[input.button];
        this.hub.send({ t: 'button', n, ms: 90 });
        break;
      }
      case 'text':
        this.hub.send({ t: 'text', s: input.text });
        break;
      case 'key': {
        const u = hidCodeForKey(input.key);
        if (u === null) break;
        this.hub.send({ t: 'key', u, d: true });
        this.hub.send({ t: 'key', u, d: false });
        break;
      }
    }
  }

  /** Replayed gestures go one after another, and never leave a finger down. */
  private gesture(display: DuoDisplay, x: number, y: number, rest: () => Promise<number[]>): Promise<void> {
    if (this.gesturesQueued >= MAX_QUEUED_GESTURES) return Promise.resolve();
    this.gesturesQueued++;
    this.gestures = this.gestures
      .catch(() => undefined)
      .then(async () => {
        if (this.closed) return;
        this.touch(display, 'down', x, y);
        const [ex, ey] = await rest();
        this.touch(display, 'up', ex, ey);
      })
      .finally(() => {
        this.gesturesQueued--;
      });
    return this.gestures;
  }

  /** Our fingers come one at a time; the phone takes one finger or a pair. */
  private liveTouch(display: DuoDisplay, phase: 'down' | 'move' | 'up', finger: number, x: number, y: number): void {
    const g = this.glass[display];
    if (phase === 'move' && !g.fingers.has(finger)) return;
    g.fingers.set(finger, { x, y });
    const [a, b] = [g.fingers.get(0), g.fingers.get(1)];
    const pair = (p: string): void => {
      this.hub?.send({ t: 'touch2', p, x1: a!.x, y1: a!.y, x2: b!.x, y2: b!.y, ...this.screenName(display) });
    };
    if (a && b) {
      if (phase === 'up') {
        // The pair lifts together. The finger that stays does not become a
        // touch of its own: its picking up mid-pinch would be a jump.
        if (g.down === 'two') pair('up');
        g.down = 'none';
        g.fingers.delete(finger);
      } else {
        pair(g.down === 'two' ? 'move' : 'down');
        g.down = 'two';
      }
    } else if (phase === 'down') {
      this.touch(display, 'down', x, y);
      g.down = 'one';
    } else if (g.down === 'one') {
      this.touch(display, phase, x, y);
    }
    if (phase === 'up') {
      g.fingers.delete(finger);
      if (g.fingers.size === 0) g.down = 'none';
    }
    if (g.idle) clearTimeout(g.idle);
    g.idle = g.fingers.size === 0 ? null : setTimeout(() => this.liftAll(display), TOUCH_IDLE_MS);
  }

  private liftAll(display: DuoDisplay): void {
    for (const finger of [...this.glass[display].fingers.keys()]) {
      const f = this.glass[display].fingers.get(finger);
      if (f) this.liveTouch(display, 'up', finger, f.x, f.y);
    }
  }

  private wheel(display: DuoDisplay, x: number, y: number, dx: number, dy: number): void {
    const s = this.duo ? DUO_SCREENS[display] : IPHONE_SCREEN;
    const limit = (v: number): number => (Number.isFinite(v) ? Math.min(4000, Math.max(-4000, v)) : 0);
    this.hub?.send({
      t: 'wheel', m: 0, dx: limit(dx), dy: limit(dy), x: clamp01(x), y: clamp01(y),
      w: s.width / s.scale, h: s.height / s.scale, ...this.screenName(display),
    });
    if (this.wheelTimer) clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => this.hub?.send({ t: 'wheel', end: true }), WHEEL_IDLE_MS);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of [this.keyframeTimer, this.wheelTimer, this.hingeTimer, this.stateTimer]) if (t) clearTimeout(t);
    for (const d of DUO_DISPLAYS) if (this.glass[d].idle) clearTimeout(this.glass[d].idle!);
    for (const l of this.lines) l.destroy();
    this.hub?.close();
    this.hub = null;
    log('phone closed');
  }
}
