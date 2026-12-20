#!/bin/bash
# make-gold.sh KIND: a new starting point for KIND's VMs (iphone | duo). Running VMs keep the old one.
set -e; K=$1; I=$(dirname "$0")/../image; C="sudo -n /usr/local/lib/simvm/simvmctl"
$C gold $K
for f in mounts.sh:/usr/local/sbin/simvm-mounts x86sim.sh:/etc/profile.d/x86sim.sh duo-sdk.py:/usr/local/bin/duo-sdk no-widgets.py:/usr/local/bin/no-widgets; do $C put gold ${f#*:} < $I/${f%%:*}; done
$C sh gold "chmod 755 /usr/local/bin/duo-sdk /usr/local/bin/no-widgets"
O=$(mktemp); $C sh gold "KIND=$K ZONE=$(readlink -f /etc/localtime | sed -n s,.*/zoneinfo/,,p); $(cat $I/prep.sh)" | tee $O
grep -q '^serving' $O && ! grep -q NOT-BOOTED $O || { echo "the $K phone did not come up: no snapshot made, the old one stays"; exit 1; }; rm $O
# the first install and launch of an app, and the way home, are in every copy's memory
$C put gold /tmp/w.tgz < $I/warmup-app.tgz; $C sim gold "KIND=$K; $(cat $I/warmup.sh)"
[ -n "$NOSETTLE" ] || $C sim gold "$(cat $I/settle.sh)"
[ -n "$NOFREEZE" ] || $C freeze
