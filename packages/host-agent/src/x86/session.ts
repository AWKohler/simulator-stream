// A session on a PC host: a fresh VM with a booted phone, the app built on the
// Mac, and the phone's screen and input once the app is in it. Sends the same
// messages, in the same order, as a session on a Mac does.
import {
  DUO_DISPLAY_INDEX,
  DUO_INPUT_FEATURES,
  INPUT_FEATURES,
  type DeviceModel,
  type HostToController,
  type Input,
  type Orientation,
} from '@sim/shared';
import { parseLiveDiagnostic } from '../build-diagnostics.js';
import { log, warn } from '../log.js';
import { encodeVideoChunk } from '../video-chunk.js';
import { DUO_SCREENS, IPHONE_SCREEN, Phone } from './phone.js';
import { BuildCancelled, RemoteBuildError, startRemoteBuild, type RemoteBuild } from './remote-build.js';
import { runInGuest, vmctl } from './vm.js';

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/;

export interface SessionDeps {
  send: (msg: HostToController) => void;
  sendBinary: (buf: Buffer) => void;
  buildUrl: string;
  buildToken: string;
}

export class X86Session {
  private readonly vmId: string;
  private readonly duo: boolean;
  private vm: Promise<string> | null = null;
  private phone: Phone | null = null;
  private warmed: Promise<void> | null = null;
  private build: RemoteBuild | null = null;
  /** Which build is the latest; an earlier one that ends late says nothing. */
  private buildNo = 0;
  private streaming = false;
  private stopping: Promise<void> | null = null;
  private orientation: Orientation;

  constructor(
    readonly sessionId: string,
    private readonly deviceModel: DeviceModel,
    orientation: Orientation | undefined,
    private readonly deps: SessionDeps,
    private readonly onError: () => void,
  ) {
    this.vmId = `s${sessionId.replace(/[^0-9a-f]/g, '').slice(0, 9)}`;
    this.duo = deviceModel === 'iPhone-Duo';
    this.orientation = orientation ?? 'portrait';
  }

  private ensureVm(): Promise<string> {
    if (!this.vm) {
      const startedAt = Date.now();
      this.vm = vmctl(`new ${this.vmId} ${this.duo ? 'duo' : 'iphone'}`).then((r) => {
        if (!r.ok || !r.socket) throw new Error(`The simulator VM did not start: ${r.error ?? 'unknown error'}`);
        log(`${this.sessionId.slice(0, 8)} ${this.deviceModel} VM ${this.vmId} up in ${Date.now() - startedAt}ms`);
        return r.socket;
      });
      this.vm.catch(() => undefined); // awaited later; not an unhandled rejection meanwhile
    }
    return this.vm;
  }

  /**
   * The first install on a phone takes ten seconds more than the next: iOS
   * starts its installer services, which a copied phone has to do afresh. So a
   * small app (in every phone image) goes through them while the Mac compiles.
   */
  private warmUp(): void {
    this.warmed ??= this.ensureVm()
      .then((vsock) =>
        runInGuest(
          vsock,
          `X="x86sim --phone phone1"; [ -d ~/warmup/HostCheck.app ] || exit 0
for i in 1 2 3; do $X install ~/warmup/HostCheck.app >/dev/null 2>&1 && break; sleep 0.5; done
$X uninstall com.botflow.hostcheck >/dev/null 2>&1`,
          { timeoutMs: 45_000 },
        ),
      )
      .then(
        () => undefined,
        (e: Error) => warn(`${this.sessionId.slice(0, 8)} warm-up: ${e.message}`),
      );
  }

  /** A phone with no app (or the app it already has). */
  async start(): Promise<void> {
    try {
      const vsock = await this.ensureVm();
      if (this.stopping) return;
      this.deps.send({ type: 'session_event', sessionId: this.sessionId, event: 'starting' });
      await this.stream(vsock);
    } catch (e) {
      this.fail((e as Error).message);
    }
  }

  async runBuild(tarball: Buffer, hints?: { scheme?: string; bundleId?: string }): Promise<void> {
    if (this.stopping) return;
    const { sessionId } = this;
    const no = ++this.buildNo;
    const current = (): boolean => !this.stopping && no === this.buildNo;
    this.build?.cancel();
    this.warmUp(); // while the Mac compiles
    const build = { type: 'build_event', sessionId } as const;
    this.deps.send({ ...build, event: 'started' });
    try {
      this.build = startRemoteBuild({
        url: this.deps.buildUrl,
        token: this.deps.buildToken,
        tarball,
        hints,
        deviceModel: this.deviceModel,
        onLog: (line, stream) => {
          if (!current()) return;
          this.deps.send({ ...build, event: 'log', line, stream });
          const diagnostic = parseLiveDiagnostic(line, '/nonexistent');
          if (diagnostic) this.deps.send({ ...build, event: 'diagnostic', diagnostic });
        },
      });
      const app = await this.build.done;
      if (!current()) return;
      this.build = null;
      if (!BUNDLE_ID.test(app.bundleId)) throw new RemoteBuildError('The built app has no usable bundle id.', app.diagnostics);
      this.deps.send({
        ...build,
        event: 'succeeded',
        scheme: app.scheme,
        bundleId: app.bundleId,
        durationMs: app.durationMs,
        diagnostics: app.diagnostics,
      });
      const vsock = await this.ensureVm();
      if (!current()) return;
      this.deps.send({ type: 'session_event', sessionId, event: 'starting' });
      await this.installAndLaunch(vsock, app.appTarGz, app.bundleId);
      if (!current()) return;
      if (this.streaming) this.sendReady();
      else await this.stream(vsock);
    } catch (e) {
      if (e instanceof BuildCancelled || !current()) return;
      this.build = null;
      const message = (e as Error).message;
      warn(`${sessionId.slice(0, 8)} build: ${message}`);
      this.deps.send({
        ...build,
        event: 'failed',
        message,
        diagnostics: e instanceof RemoteBuildError ? e.diagnostics : undefined,
      });
      if (!this.streaming) this.fail(message);
    }
  }

  private async installAndLaunch(vsock: string, appTarGz: Buffer, bundleId: string): Promise<void> {
    await this.warmed;
    if (this.stopping) return;
    const startedAt = Date.now();
    // duo-sdk (infra/pc/image): an app the Mac built with an older Xcode gets
    // both of the Duo's screens in full, as one built with Xcode 27.1 does.
    // Both steps are tried again: iOS turns the first one away now and then
    // while its services start ("connection interrupted", "busy").
    const r = await runInGuest(
      vsock,
      `set -e
D=$(mktemp -d); trap 'rm -rf "$D" /tmp/app.tgz' EXIT
tar xzf /tmp/app.tgz -C "$D"; A=$(find "$D" -mindepth 1 -maxdepth 1 -name '*.app' -type d | head -1); [ -n "$A" ]
${this.duo ? 'duo-sdk "$A"' : ''}
try() { for i in 1 2 3 4; do x86sim --phone phone1 "$@" && return; sleep 0.7; done; return 1; }
try install "$A" || { echo INSTALL-FAILED; exit 3; }
try launch --terminate-running-process ${bundleId} || { echo LAUNCH-FAILED; exit 4; }`,
      { timeoutMs: 120_000, file: { path: '/tmp/app.tgz', data: appTarGz } },
    );
    if (r.code !== 0) {
      warn(`${this.sessionId.slice(0, 8)} install: ${JSON.stringify(r.out.slice(-600))}`);
      throw new Error(r.code === 4 ? 'The app was installed but did not open.' : 'The app could not be installed in the simulator.');
    }
    log(`${this.sessionId.slice(0, 8)} installed and launched in ${Date.now() - startedAt}ms`);
  }

  private async stream(vsock: string): Promise<void> {
    const { sessionId } = this;
    const phone = new Phone(vsock, this.duo, {
      onVideoConfig: (config, display) =>
        this.deps.send({ type: 'video_config', sessionId, ...config, ...(display ? { display } : {}) }),
      onVideo: (chunk, display) =>
        this.deps.sendBinary(
          encodeVideoChunk(sessionId, chunk.timestampMs, chunk.keyframe, chunk.data, display ? DUO_DISPLAY_INDEX[display] : 0),
        ),
      onDuoState: (state) => this.deps.send({ type: 'duo_state', sessionId, ...state }),
      onFatal: (message) => this.fail(message),
    });
    this.phone = phone;
    await phone.start();
    if (this.stopping) return phone.close();
    this.streaming = true;
    if (!this.duo) this.setOrientation(this.orientation);
    this.sendReady();
  }

  private sendReady(): void {
    const { sessionId } = this;
    const s = this.duo ? DUO_SCREENS.inner : IPHONE_SCREEN;
    this.deps.send({
      type: 'session_event',
      sessionId,
      event: 'ready',
      payload: {
        windowInfo: { id: 0, x: 0, y: 0, w: s.width, h: s.height, scale: 1 },
        screenRect: { left: 0, top: 0, right: s.width, bottom: s.height },
        deviceLogical: { w: Math.round(s.width / s.scale), h: Math.round(s.height / s.scale) },
        features: this.duo ? [...INPUT_FEATURES, ...DUO_INPUT_FEATURES] : [...INPUT_FEATURES],
      },
    });
    const duo = this.phone?.duoState();
    if (duo) this.deps.send({ type: 'duo_state', sessionId, ...duo });
  }

  setOrientation(orientation: Orientation): void {
    this.orientation = orientation;
    if (this.duo || !this.streaming) return;
    this.phone?.setOrientation(orientation);
    this.deps.send({ type: 'orientation', sessionId: this.sessionId, orientation });
  }

  handleInput(input: Input): void {
    void this.phone?.handleInput(input).catch((e: unknown) => warn(`input ${input.kind}: ${(e as Error).message}`));
  }

  private fail(message: string): void {
    if (this.stopping) return;
    this.deps.send({ type: 'session_event', sessionId: this.sessionId, event: 'error', payload: { message } });
    this.onError();
  }

  /** Destroys the VM and everything in it. `ended` follows only then: it is
   * what lets the controller give the slot to someone else. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.build?.cancel();
      this.phone?.close();
      if (this.vm) {
        await this.vm.catch(() => undefined); // never remove one that is still being made
        for (let i = 0; i < 3; i++) {
          const r = await vmctl(`rm ${this.vmId}`).catch((e: Error) => ({ ok: false, error: e.message }));
          if (r.ok) break;
          warn(`${this.sessionId.slice(0, 8)} could not remove ${this.vmId}: ${r.error}`);
        }
      }
      this.deps.send({ type: 'session_event', sessionId: this.sessionId, event: 'ended' });
    })();
    return this.stopping;
  }
}
