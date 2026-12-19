// Host agent for a PC that runs iOS simulators without a Mac (Linux, x86-64,
// x86sim in one Firecracker VM per session). It speaks the same protocol to
// the controller as the Mac agent in ../index.ts, with three differences it
// announces: an iPhone Duo takes two slots, it has no iPad, and it builds
// nothing (a Mac does, see remote-build.ts).
import os from 'node:os';
import { DUO_INPUT_FEATURES, type DeviceModel } from '@sim/shared';
import { ControllerClient, type ControllerToHostCmd } from '../controller-client.js';
import { log, warn } from '../log.js';
import { X86Session, type SessionDeps } from './session.js';
import { vmctl } from './vm.js';

const required = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

async function main(): Promise<void> {
  const slots = Math.max(1, parseInt(process.env.HOST_SLOTS ?? '16', 10));
  const duoCost = Math.max(1, parseInt(process.env.SIM_DUO_COST ?? '2', 10));
  const sessions = new Map<string, X86Session>();

  // Sessions do not outlive this process, nor do their VMs.
  const cleaned = await vmctl('clean');
  if (!cleaned.ok) throw new Error(`VM service: ${cleaned.error}`);
  const { kinds = [] } = await vmctl('kinds');
  const deviceModels: DeviceModel[] = [];
  if (kinds.includes('iphone')) deviceModels.push('iPhone-16-Pro');
  if (kinds.includes('duo')) deviceModels.push('iPhone-Duo');
  if (deviceModels.length === 0) throw new Error('no phone image is installed (see infra/pc/README.md)');

  const client = new ControllerClient(
    {
      url: process.env.CONTROLLER_URL ?? 'ws://127.0.0.1:8080/ws/host',
      hostId: process.env.HOST_ID ?? os.hostname(),
      hostToken: required('HOST_TOKEN'),
      slots,
      kind: 'vm',
      deviceModels,
      deviceCosts: { 'iPhone-Duo': duoCost },
      builds: { device: false, simulator: false },
      hardware: 'non-apple',
    },
    { onCommand: handle },
    () => [...sessions.keys()],
  );
  const deps: SessionDeps = {
    send: (m) => client.send(m),
    sendBinary: (b) => client.sendBinary(b),
    buildUrl: required('SIM_BUILD_URL'),
    buildToken: required('SIM_BUILD_TOKEN'),
  };

  function session(id: string, model: DeviceModel = 'iPhone-16-Pro', orientation?: 'portrait' | 'landscape'): X86Session | null {
    const existing = sessions.get(id);
    if (existing) return existing;
    if (!deviceModels.includes(model)) {
      client.send({ type: 'session_event', sessionId: id, event: 'error', payload: { message: `This simulator host has no ${model}.` } });
      client.send({ type: 'session_event', sessionId: id, event: 'ended' });
      return null;
    }
    const s = new X86Session(id, model, orientation, deps, () => void stop(id));
    sessions.set(id, s);
    return s;
  }

  async function stop(id: string): Promise<void> {
    const s = sessions.get(id);
    if (!s) return;
    await s.stop();
    sessions.delete(id);
  }

  function handle(cmd: ControllerToHostCmd): void {
    switch (cmd.type) {
      case 'start_session':
        void session(cmd.sessionId, cmd.deviceModel, cmd.orientation)?.start();
        break;
      case 'build_session':
        void session(cmd.sessionId, cmd.deviceModel, cmd.orientation)?.runBuild(Buffer.from(cmd.tarballBase64, 'base64'), cmd.hints);
        break;
      case 'stop_session':
        void stop(cmd.sessionId);
        break;
      case 'set_orientation':
        sessions.get(cmd.sessionId)?.setOrientation(cmd.orientation);
        break;
      case 'input':
        sessions.get(cmd.sessionId)?.handleInput(cmd.input);
        break;
      case 'build_device':
        client.send({ type: 'device_build_event', buildId: cmd.buildId, event: 'failed', message: 'This simulator host cannot build apps.' });
        break;
      case 'build_app_store':
        client.send({ type: 'app_store_build_event', buildId: cmd.buildId, event: 'failed', message: 'This simulator host cannot build apps.' });
        break;
      default:
        break; // calibration and cameras: nothing to do here
    }
  }

  log(`PC simulator host: ${slots} slots, ${deviceModels.join(' + ')} (Duo = ${duoCost}), ${DUO_INPUT_FEATURES.length} Duo inputs`);
  client.start();

  const shutdown = (signal: string): void => {
    log(`${signal}: ending ${sessions.size} session(s)`);
    void Promise.race([
      Promise.all([...sessions.keys()].map(stop)),
      new Promise((r) => setTimeout(r, 15_000)),
    ]).finally(() => {
      client.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (e) => warn(`unhandled: ${(e as Error)?.message ?? e}`));
main().catch((e: Error) => {
  warn(`cannot start: ${e.message}`);
  process.exit(1);
});
