#!/bin/bash
# Installs the jailed iPhone microVM prototype. Undo: uninstall.sh
set -euo pipefail
[[ $EUID == 0 ]]; H=/home/ai-club-pc/simvm; L=/usr/local/lib/simvm; D=/var/lib/simvm; F=$H/files/root
for u in sandbox-egress simvm-web; do id $u >/dev/null 2>&1 || useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin $u; done
install -d -m 755 $L $D /etc/sandbox-host; install -d -m 750 -g simvm-web /etc/simvm
install -m 755 $H/bin/firecracker $H/bin/jailer $F/egressd $F/simvm-web $F/simvmctl $F/uninstall.sh $L/
ln -sfn $L/simvmctl /usr/local/sbin/simvmctl
install -m 644 $F/nftables.conf /etc/sandbox-host/nftables.conf; install -m 640 -g sandbox-egress $F/egress.json /etc/sandbox-host/egress.json
if [[ ! -f /var/lib/simvm.btrfs ]]; then truncate -s 200G /var/lib/simvm.btrfs; chmod 600 /var/lib/simvm.btrfs; mkfs.btrfs -q -L simvm /var/lib/simvm.btrfs; fi
cat > /etc/systemd/system/var-lib-simvm.mount <<U
[Unit]
Description=iPhone microVM storage
[Mount]
What=/var/lib/simvm.btrfs
Where=/var/lib/simvm
Type=btrfs
Options=loop,noatime
[Install]
WantedBy=multi-user.target
U
cp $F/../../files/units/*.service /etc/systemd/system/
systemctl daemon-reload; systemctl enable -q --now var-lib-simvm.mount
install -d -m 755 $D $D/jail $D/jail/firecracker; install -d -m 700 $D/state $D/base $D/gold; install -d -m 750 -g simvm-web $D/web; chmod 755 $D/jail
[[ -f /etc/simvm/web.json ]] || { printf '{"listen":"127.0.0.1:8090","domain":"","hosts":{"%s:8443":"demo"},"secret":"%s"}\n' "$(tailscale status --json | python3 -Ic 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip(".").lower())')" "$(openssl rand -hex 32)" > /etc/simvm/web.json; chown root:simvm-web /etc/simvm/web.json; chmod 640 /etc/simvm/web.json; }
# the account may run this one root-owned command without a password
echo 'ai-club-pc ALL=(root) NOPASSWD: /usr/local/lib/simvm/simvmctl' > /etc/sudoers.d/simvm.tmp; chmod 440 /etc/sudoers.d/simvm.tmp; visudo -cqf /etc/sudoers.d/simvm.tmp && mv /etc/sudoers.d/simvm.tmp /etc/sudoers.d/simvm
systemctl enable -q --now sandbox-host-firewall sandbox-host-egress simvm-web
tailscale serve --bg --yes --https=8443 http://127.0.0.1:8090 >/dev/null
if [[ ! -f $D/base/ios.ext4 ]]; then for f in ios.ext4 root.ext4; do cp --sparse=always $H/img/$f $D/base/$f.tmp; mv $D/base/$f.tmp $D/base/$f; done; cp $H/bin/vmlinux $D/base/vmlinux; chmod 444 $D/base/ios.ext4 $D/base/vmlinux; chmod 600 $D/base/root.ext4; fi
systemctl is-active var-lib-simvm.mount sandbox-host-firewall sandbox-host-egress simvm-web; ls -las $D/base; echo INSTALLED
