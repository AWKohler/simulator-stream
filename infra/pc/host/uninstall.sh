#!/bin/bash
# Removes everything install.sh added (VM disks included)
[[ $EUID == 0 ]] || exit 1
for f in /var/lib/simvm/state/*.json; do [[ -f $f ]] && /usr/local/lib/simvm/simvmctl rm "$(basename "$f" .json)"; done
tailscale serve --https=8443 off
systemctl disable --now simvm-web sandbox-host-egress sandbox-host-firewall var-lib-simvm.mount
nft delete table inet sandbox_host
rm -f /etc/systemd/system/{simvm-web,sandbox-host-egress,sandbox-host-firewall}.service /etc/systemd/system/var-lib-simvm.mount /etc/sudoers.d/simvm /usr/local/sbin/simvmctl /var/lib/simvm.btrfs
rm -rf /etc/simvm /etc/sandbox-host /usr/local/lib/simvm; rmdir /var/lib/simvm; userdel simvm-web; userdel sandbox-egress; systemctl daemon-reload
