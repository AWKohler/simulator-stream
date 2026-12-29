#!/bin/bash
# Installs the simulator services (run as root, after ../host/install.sh). Undo: uninstall.sh
# Reads /home/ai-club-pc/simvm/secrets/{controller.env,agent.env,tunnel.json,tunnel.yml} once and takes them over.
set -euo pipefail
[[ $EUID == 0 ]]; F=/home/ai-club-pc/simvm/files; L=/usr/local/lib/simvm; D=/var/lib/simvm; X=/home/ai-club-pc/simvm/secrets
python3 -Ic "import ast;ast.parse(open('$F/host/simvmctl').read())"
id simstream >/dev/null 2>&1 || useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin simstream
install -m 755 $F/host/simvmctl $L/simvmctl
# the iPhone's files move under its name; running VMs keep theirs (hard links)
[[ -f $D/base/ios.ext4 && ! -f $D/base/ios-iphone.ext4 ]] && mv $D/base/ios.ext4 $D/base/ios-iphone.ext4
if [[ -f $D/gold/meta ]]; then mkdir -m 755 $D/gold/iphone; mv $D/gold/{meta,mem,state,root.ext4} $D/gold/iphone/; ln $D/base/ios-iphone.ext4 $D/gold/iphone/ios.ext4; fi
install -m 644 $F/host/units/simvm-{ctl.socket,ctl@.service,clean.service} $F/simstream/simstream-*.{service,path} /etc/systemd/system/
install -d -m 755 /etc/simstream; install -d -m 755 -o ai-club-pc -g ai-club-pc /opt/simstream
if [[ -d $X ]]; then for f in controller.env agent.env tunnel.json tunnel.yml; do [[ -f $X/$f ]] && install -m 600 $X/$f /etc/simstream/$f; done; chmod 644 /etc/simstream/tunnel.yml; rm -rf $X; fi
touch /run/simvm-clean.done   # VMs of this boot stay
systemctl daemon-reload; systemctl enable -q --now simvm-ctl.socket simstream-deploy.path; systemctl enable -q simvm-clean.service simstream-controller simstream-agent
systemctl enable -q --now simstream-tunnel
ls -la /etc/simstream $D/gold/iphone; systemctl is-active simvm-ctl.socket simstream-deploy.path simstream-tunnel; echo INSTALLED
