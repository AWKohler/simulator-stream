// Compiling an app needs a Mac. This asks one — another simulator host's
// controller — to build the session's project for the simulator and hands back
// the .app as a .tar.gz. The Mac compiles in a throw-away macOS VM, exactly as
// for its own sessions.
import { BuildDiagnostic, DeviceBuildSummary, type DeviceModel, type LogStream } from '@sim/shared';
import { z } from 'zod';
import { sleep } from '../util.js';

const POLL_MS = 400;
const MAX_APP_BYTES = 80 * 1024 * 1024;
const TIMEOUT_MS = parseInt(process.env.SIM_BUILD_TIMEOUT_MS ?? '900000', 10);

export class BuildCancelled extends Error {
  constructor() {
    super('Build cancelled.');
  }
}

export class RemoteBuildError extends Error {
  constructor(
    message: string,
    readonly diagnostics: BuildDiagnostic[] = [],
  ) {
    super(message);
  }
}

export interface RemoteBuildResult {
  appTarGz: Buffer;
  scheme: string;
  bundleId: string;
  durationMs: number;
  diagnostics: BuildDiagnostic[];
}

export interface RemoteBuild {
  done: Promise<RemoteBuildResult>;
  cancel: () => void;
}

const Summary = DeviceBuildSummary.extend({ diagnostics: z.array(BuildDiagnostic).catch([]) });

export function startRemoteBuild(opts: {
  url: string;
  token: string;
  tarball: Buffer;
  deviceModel: DeviceModel;
  hints?: { scheme?: string; bundleId?: string };
  onLog: (line: string, stream: LogStream) => void;
}): RemoteBuild {
  const base = `${opts.url.replace(/\/+$/, '')}/api/device-builds`;
  const headers = { 'x-platform-token': opts.token };
  const abort = new AbortController();
  let buildId: string | null = null;

  const call = async (path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> => {
    const res = await fetch(base + path, {
      ...init,
      headers: { ...headers, ...init.headers },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (res.ok) return res;
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    const detail = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;
    throw Object.assign(new RemoteBuildError(`The Mac that builds apps refused: ${detail}`), { status: res.status });
  };

  const run = async (): Promise<RemoteBuildResult> => {
    const startedAt = Date.now();
    let summary: z.infer<typeof Summary>;
    try {
      const res = await call(
        '',
        {
          method: 'POST',
          body: new Uint8Array(opts.tarball),
          headers: {
            'content-type': 'application/gzip',
            'x-build-target': 'simulator',
            'x-build-device-model': opts.deviceModel,
            ...(opts.hints?.scheme ? { 'x-build-scheme': encodeHeader(opts.hints.scheme) } : {}),
            ...(opts.hints?.bundleId ? { 'x-build-bundle-id': encodeHeader(opts.hints.bundleId) } : {}),
          },
        },
        120_000,
      );
      summary = Summary.parse(await res.json());
    } catch (e) {
      if (abort.signal.aborted) throw new BuildCancelled();
      if (e instanceof RemoteBuildError) throw e;
      throw new RemoteBuildError(`The Mac that builds apps could not be reached (${(e as Error).message}).`);
    }
    if (summary.target !== 'simulator') {
      throw new RemoteBuildError('The Mac that builds apps is too old to build for other hosts.');
    }
    buildId = summary.buildId;
    let after = 0;
    let failures = 0;
    for (;;) {
      for (const l of summary.logs) opts.onLog(l.line, l.stream);
      after = summary.nextLog ?? after + summary.logs.length;
      if (summary.state === 'failed') throw new RemoteBuildError(summary.error ?? 'Build failed.', summary.diagnostics);
      if (summary.state === 'succeeded') break;
      if (Date.now() - startedAt > TIMEOUT_MS) {
        cancelRemote();
        throw new RemoteBuildError('The build took too long.');
      }
      await sleep(POLL_MS);
      if (abort.signal.aborted) throw new BuildCancelled();
      try {
        summary = Summary.parse(await (await call(`/${buildId}?after=${after}`)).json());
        failures = 0;
      } catch (e) {
        if (abort.signal.aborted) throw new BuildCancelled();
        // A dropped connection is retried; "no such build" (the Mac restarted) is final.
        if ((e as { status?: number }).status === 404) throw new RemoteBuildError('The Mac that builds apps restarted during the build. Try again.');
        if (++failures > 20) throw new RemoteBuildError(`Lost the Mac that builds apps (${(e as Error).message}).`);
        await sleep(1000);
        summary = { ...summary, logs: [], nextLog: after };
      }
    }
    const res = await call(`/${buildId}/app`, {}, 180_000);
    const appTarGz = await readCapped(res, MAX_APP_BYTES);
    return {
      appTarGz,
      scheme: summary.scheme ?? 'App',
      bundleId: summary.bundleId ?? '',
      durationMs: summary.durationMs ?? Date.now() - startedAt,
      diagnostics: summary.diagnostics,
    };
  };

  const cancelRemote = (): void => {
    if (!buildId) return;
    void fetch(`${base}/${buildId}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  };

  return {
    done: run().catch((e: unknown) => {
      throw abort.signal.aborted ? new BuildCancelled() : e;
    }),
    cancel: () => {
      if (abort.signal.aborted) return;
      abort.abort();
      cancelRemote();
    },
  };
}

/** Header values are Latin-1; a name outside it is left to the Mac to discover. */
function encodeHeader(value: string): string {
  return /^[\x20-\x7e]{1,200}$/.test(value) ? value : '';
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > max) throw new RemoteBuildError('The built app is too large to send to this simulator host.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
