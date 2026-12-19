// A PC host next to a Mac: sessions that take more than one slot, and apps
// compiled on the Mac for it.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, beforeEach, describe, test } from 'node:test';
import express from 'express';
import type { DeviceModel } from '@sim/shared';
import { Orchestrator, type HostRecord } from '../src/orchestrator.js';
import { deviceBuildRouter } from '../src/routes/device-builds.js';

type Sent = { type: string; [k: string]: unknown };

function host(hostId: string, over: Partial<HostRecord> = {}): HostRecord & { sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    hostId,
    slots: 16,
    deviceModels: ['iPhone-16-Pro', 'iPhone-Duo'],
    kind: 'vm',
    deviceCosts: { 'iPhone-Duo': 2 },
    builds: { device: false, simulator: false },
    hardware: 'non-apple',
    resources: {} as HostRecord['resources'],
    activeSessionIds: new Set(),
    lastHeartbeat: Date.now(),
    ...over,
    send: (m) => void sent.push(m as Sent),
    sent,
  } as HostRecord & { sent: Sent[] };
}

const mac = () =>
  host('mac', { slots: 2, deviceModels: ['iPhone-16-Pro', 'iPad-Pro'], deviceCosts: {}, builds: { device: true, simulator: true }, hardware: 'apple' });

let orch: Orchestrator;
const opened: Server[] = [];
beforeEach(() => void (orch = new Orchestrator()));
after(() => {
  for (const s of opened) s.close();
  setImmediate(() => process.exit()); // the orchestrator's timers
});

const open = (model: DeviceModel): string => orch.createSession(model).sessionId;
const placed = (id: string): boolean => orch.getSession(id)?.hostId != null;
const end = (id: string): void => {
  orch.endSession(id);
  orch.confirmEndSession(id);
};

describe('a Duo takes two of the sixteen slots', () => {
  test('sixteen iPhones, eight Duos, or a mix', () => {
    for (const [phones, duos] of [[16, 0], [0, 8], [10, 3], [1, 7]] as const) {
      orch = new Orchestrator();
      const pc = host('pc');
      orch.registerHost(pc);
      const ids = [...Array<DeviceModel>(duos).fill('iPhone-Duo'), ...Array<DeviceModel>(phones).fill('iPhone-16-Pro')].map(open);
      assert.ok(ids.every(placed), `${phones} iPhones and ${duos} Duos fit`);
      assert.equal(orch.usedSlots(pc), phones + 2 * duos);
      assert.equal(placed(open('iPhone-Duo')), false);
      assert.equal(placed(open('iPhone-16-Pro')), false);
    }
  });

  test('one free slot is not enough for a Duo, and the slot is kept for it until a second frees', () => {
    orch.registerHost(host('pc'));
    const phones = Array.from({ length: 15 }, () => open('iPhone-16-Pro'));
    const duo = open('iPhone-Duo');
    assert.equal(placed(duo), false);
    const later = open('iPhone-16-Pro');
    assert.equal(placed(later), false, 'a later iPhone does not jump the waiting Duo');
    end(phones[0]);
    assert.equal(placed(duo), true);
    assert.equal(placed(later), false);
    end(phones[1]);
    assert.equal(placed(later), true);
  });

  test('a waiting Duo does not hold up iPhones on a Mac that has none', () => {
    const pc = host('pc', { slots: 2 });
    orch.registerHost(pc);
    open('iPhone-Duo');
    open('iPhone-Duo');
    orch.registerHost(mac());
    assert.equal(orch.getSession(open('iPhone-16-Pro'))?.hostId, 'mac');
  });

  test('a heartbeat that does not list a session yet does not free its slots', () => {
    const pc = host('pc', { slots: 2 });
    orch.registerHost(pc);
    const duo = open('iPhone-Duo');
    orch.recordHeartbeat('pc', [], {} as HostRecord['resources']);
    assert.equal(orch.usedSlots(pc), 2);
    assert.equal(placed(open('iPhone-16-Pro')), false);
    end(duo);
    assert.equal(orch.usedSlots(pc), 1);
  });
});

describe('builds', () => {
  test('never go to a host that cannot compile', () => {
    const pc = host('pc');
    orch.registerHost(pc);
    assert.equal(orch.createDeviceBuild('x').state, 'failed');
    assert.equal(orch.createDeviceBuild('x', undefined, 'simulator').state, 'failed');
    const m = mac();
    orch.registerHost(m);
    assert.equal(orch.createDeviceBuild('x').hostId, 'mac');
    assert.equal(orch.createDeviceBuild('x', undefined, 'simulator', 'iPhone-Duo').hostId, 'mac');
    assert.deepEqual(m.sent.map((s) => [s.type, s.target, s.deviceModel]), [
      ['build_device', undefined, undefined],
      ['build_device', 'simulator', 'iPhone-Duo'],
    ]);
    assert.equal(pc.sent.length, 0);
  });

  test('a cancelled simulator build tells the Mac, and a late result changes nothing', () => {
    const m = mac();
    orch.registerHost(m);
    const { buildId } = orch.createDeviceBuild('x', undefined, 'simulator');
    orch.cancelSimulatorBuild(buildId);
    assert.equal(m.sent.at(-1)?.type, 'cancel_build');
    orch.handleDeviceBuildEvent({ buildId, event: 'succeeded', ipaBase64: 'eA==' });
    assert.equal(orch.getDeviceBuild(buildId)?.state, 'failed');
    assert.equal(orch.getDeviceBuildArtifact(buildId), null);
    // A device build is a user's own: not cancellable this way.
    const device = orch.createDeviceBuild('x');
    orch.cancelSimulatorBuild(device.buildId);
    assert.notEqual(orch.getDeviceBuild(device.buildId)?.state, 'failed');
  });

  test("the PC's token makes and reads simulator builds, and nothing else", async () => {
    orch.registerHost(mac());
    const app = express();
    app.use('/b', deviceBuildRouter(orch, { platformToken: 'platform', simulatorBuildToken: 'pc', maxBuildBodyBytes: 1e6 }));
    const server = createServer(app).listen(0, '127.0.0.1');
    opened.push(server);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/b`;
    const call = (path: string, token: string | null, init: RequestInit = {}) =>
      fetch(base + path, { ...init, headers: { ...(token ? { 'x-platform-token': token } : {}), 'content-type': 'application/gzip', ...init.headers } });
    const post = (token: string | null, target?: string) =>
      call('/', token, { method: 'POST', body: 'tar', headers: target ? { 'x-build-target': target } : {} });

    assert.equal((await post(null, 'simulator')).status, 401);
    assert.equal((await post('wrong', 'simulator')).status, 401);
    assert.equal((await post('pc')).status, 403);
    assert.equal((await post('pc', 'device')).status, 403);
    const own = (await (await post('pc', 'simulator')).json()) as { buildId: string; target: string };
    assert.equal(own.target, 'simulator');
    const users = (await (await post('platform')).json()) as { buildId: string };

    orch.handleDeviceBuildEvent({ buildId: own.buildId, event: 'log', line: 'one' });
    orch.handleDeviceBuildEvent({ buildId: own.buildId, event: 'log', line: 'two' });
    const more = (await (await call(`/${own.buildId}?after=1`, 'pc')).json()) as { logs: { line: string }[]; nextLog: number };
    assert.deepEqual([more.logs.map((l) => l.line), more.nextLog], [['two'], 2]);
    orch.handleDeviceBuildEvent({ buildId: own.buildId, event: 'succeeded', ipaBase64: Buffer.from('app').toString('base64') });
    assert.equal(await (await call(`/${own.buildId}/app`, 'pc')).text(), 'app');

    for (const path of [`/${users.buildId}`, `/${users.buildId}/ipa`, `/${users.buildId}/app`]) assert.equal((await call(path, 'pc')).status, 404);
    assert.equal((await call(`/${users.buildId}`, 'pc', { method: 'DELETE' })).status, 404);
    assert.equal((await call(`/${users.buildId}`, 'platform')).status, 200);
  });
});
