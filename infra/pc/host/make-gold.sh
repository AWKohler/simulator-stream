#!/bin/bash
# make-gold.sh KIND: a new starting point for KIND's VMs (iphone | duo). Running VMs keep the old one.
set -e; K=$1; I=$(dirname "$0")/../image; C="sudo -n /usr/local/lib/simvm/simvmctl"
$C gold $K
for f in mounts.sh:/usr/local/sbin/simvm-mounts duo-sdk.py:/usr/local/bin/duo-sdk no-widgets.py:/usr/local/bin/no-widgets; do $C put gold ${f#*:} < $I/${f%%:*}; done
# x86sim itself, the version this computer has (~/.local/share/x86sim/app)
A=$(readlink -f ~/.local/share/x86sim/cli/..); V=${A##*/}
tar cf - -C ${A%/*} $V | $C put gold /var/tmp/app.tar
$C sh gold "set -e; cd /home/sim/.local/share/x86sim; [ -d app/$V ] || rm -rf app/*; tar xf /var/tmp/app.tar -C app; rm /var/tmp/app.tar; chown -R sim: app/$V
for l in cli host linux tests tools; do ln -sfn app/$V/\$l \$l; done; ln -sfn app/$V/darling-userns darling-prefix
echo $V > version; echo '{\"done_version\":\"$V\"}' > setup.json; chown -h sim: version setup.json cli host linux tests tools darling-prefix; ls -la /home/sim/.local/bin"
$C put gold /etc/profile.d/x86sim.sh < $I/x86sim.sh
$C sh gold "chmod 755 /usr/local/bin/duo-sdk /usr/local/bin/no-widgets"
O=$(mktemp); $C sh gold "KIND=$K GPU=$GPU ZONE=$(readlink -f /etc/localtime | sed -n s,.*/zoneinfo/,,p); $(cat $I/prep.sh)" | tee $O
grep -q '^serving' $O && ! grep -q NOT-BOOTED $O || { echo "the $K phone did not come up: no snapshot made, the old one stays"; exit 1; }; rm $O
# the first install and launch of an app, and the way home, are in every copy's memory
$C put gold /tmp/w.tgz < $I/warmup-app.tgz; $C sim gold "KIND=$K; $(cat $I/warmup.sh)"
[ -n "$NOSETTLE" ] || $C sim gold "$(cat $I/settle.sh)"
[ -n "$NOFREEZE" ] || $C freeze
