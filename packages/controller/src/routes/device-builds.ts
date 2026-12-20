import type { Router, Request, Response, NextFunction } from 'express';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { DeviceModel, type DeviceBuildSummary } from '@sim/shared';
import type { DeviceBuildRecord, Orchestrator } from '../orchestrator.js';
import { log, warn } from '../log.js';

export interface DeviceBuildRouterOptions {
  platformToken: string | null;
  /** Accepted in place of the platform token for simulator builds only. */
  simulatorBuildToken?: string | null;
  maxBuildBodyBytes: number;
}

export function deviceBuildRouter(
  orch: Orchestrator,
  options: DeviceBuildRouterOptions,
): Router {
  const router = express.Router();

  const requirePlatformToken = (req: Request, res: Response, next: NextFunction): void => {
    if (!options.platformToken) {
      next();
      return;
    }
    const provided = req.header('x-platform-token');
    if (provided === options.platformToken) {
      next();
      return;
    }
    if (provided && options.simulatorBuildToken && sameToken(provided, options.simulatorBuildToken)) {
      // Another simulator host: it may start simulator builds and read or
      // cancel those. A device build does not exist as far as it can tell.
      const build = req.method === 'POST' ? null : orch.getDeviceBuild(req.path.split('/')[1] ?? '');
      if (req.method === 'POST' ? req.header('x-build-target') === 'simulator' : build?.target === 'simulator') {
        next();
      } else if (req.method === 'POST') {
        res.status(403).json({ error: 'this token is for simulator builds only' });
      } else {
        res.status(404).json({ error: 'device build not found' });
      }
      return;
    }
    res.status(401).json({ error: 'invalid X-Platform-Token' });
  };

  router.use(requirePlatformToken);

  router.post(
    '/',
    express.raw({ type: '*/*', limit: options.maxBuildBodyBytes }),
    (req: Request, res: Response) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: 'missing tarball body' });
        return;
      }

      const scheme = req.header('x-build-scheme') || undefined;
      const bundleId = req.header('x-build-bundle-id') || undefined;
      const target = req.header('x-build-target') === 'simulator' ? 'simulator' : 'device';
      const deviceModel = DeviceModel.safeParse(req.header('x-build-device-model')).data;
      const build = orch.createDeviceBuild(body.toString('base64'), { scheme, bundleId }, target, deviceModel);
      log(`${target === 'simulator' ? 'Simulator' : 'Device'} build requested ${build.buildId.slice(0, 8)} (${body.length} bytes)`);
      res.status(202).json(toSummary(build, req));
    },
  );

  router.get('/:id', (req: Request<{ id: string }>, res: Response) => {
    const build = orch.getDeviceBuild(req.params.id);
    if (!build) {
      res.status(404).json({ error: 'device build not found' });
      return;
    }
    res.json(toSummary(build, req));
  });

  router.delete('/:id', (req: Request<{ id: string }>, res: Response) => {
    orch.cancelSimulatorBuild(req.params.id);
    res.status(204).end();
  });

  router.get(['/:id/ipa', '/:id/app'], (req: Request<{ id: string }>, res: Response) => {
    const build = orch.getDeviceBuild(req.params.id);
    if (!build) {
      res.status(404).json({ error: 'device build not found' });
      return;
    }
    if (build.state !== 'succeeded') {
      res.status(409).json({ error: 'device build is not ready', state: build.state });
      return;
    }
    const artifact = orch.getDeviceBuildArtifact(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'IPA artifact expired or missing' });
      return;
    }

    const name = `${sanitizeFileName(build.scheme ?? 'BotflowApp')}.${build.target === 'simulator' ? 'app.tar.gz' : 'ipa'}`;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Content-Length', String(artifact.length));
    res.end(artifact);
  });

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number; statusCode?: number }).status ??
      (err as { status?: number; statusCode?: number }).statusCode ??
      500;
    const message = (err as { message?: string }).message ?? 'internal error';
    if (status >= 500) warn(`device build route error: ${message}`);
    res.status(status).json({ error: message });
  });

  return router;
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function toSummary(build: DeviceBuildRecord, req: Request): DeviceBuildSummary {
  const after = Math.max(0, parseInt(String(req.query.after ?? '0'), 10) || 0);
  return {
    buildId: build.buildId,
    state: build.state,
    createdAt: build.createdAt,
    updatedAt: build.updatedAt,
    hostId: build.hostId,
    scheme: build.scheme,
    bundleId: build.bundleId,
    durationMs: build.durationMs,
    unsigned: build.unsigned,
    diagnostics: build.diagnostics,
    logs: build.logs.slice(Math.max(0, after - build.logsDropped)),
    error: build.error,
    target: build.target,
    firstLog: Math.max(after, build.logsDropped),
    nextLog: build.logsDropped + build.logs.length,
    ipaUrl: build.state === 'succeeded' && build.target === 'device' ? absoluteUrl(req, `/api/device-builds/${build.buildId}/ipa`) : null,
  };
}

function absoluteUrl(req: Request, path: string): string {
  const proto = req.header('x-forwarded-proto') ?? req.protocol;
  const host = req.header('x-forwarded-host') ?? req.header('host') ?? 'localhost';
  return `${proto}://${host}${path}`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'BotflowApp';
}
