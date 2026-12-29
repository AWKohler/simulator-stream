#!/bin/bash
# deploy.sh [ssh-host]: put this checkout's controller and PC agent on the PC and restart them (ends running sessions).
set -euo pipefail
H=${1:-aiclub}; cd "$(dirname "$0")/../../.."; V=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- packages || echo -dirty)-$(date +%s)
NODE=v22.24.0; SUM=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
tar czf - --exclude node_modules --exclude .next package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json packages/{shared,controller,host-agent} | ssh "$H" "set -e; cd /opt/simstream
if [ ! -x node/bin/node ]; then curl -fsSLo n.tar.xz https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz; echo '$SUM  n.tar.xz' | sha256sum -c --quiet; mkdir -p node; tar xJf n.tar.xz -C node --strip-components 1; rm n.tar.xz; fi
export PATH=/opt/simstream/node/bin:\$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
mkdir -p releases/$V; tar xzf - -C releases/$V 2>/dev/null; cd releases/$V; corepack pnpm install --frozen-lockfile --filter @sim/controller --filter @sim/host-agent --filter @sim/shared >install.log 2>&1 || { tail -20 install.log; exit 1; }
cd ../..; ln -sfn releases/$V current; echo $V > DEPLOYED; ls -1dt releases/* | tail -n +4 | xargs -r rm -rf; echo deployed $V"
