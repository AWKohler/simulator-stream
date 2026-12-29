#!/bin/bash
# shared read-only iOS files underneath, this VM's own changes on top
set -e
modprobe -a overlay virtio_pmem nd_pmem
for i in $(seq 100); do [ -b /dev/pmem0 -o -b /dev/vdb ] && break; sleep .05; done
H=/home/sim/.local/share/x86sim; C=/home/sim/.cache/x86sim
mkdir -p /ro /var/lib/simvm
mountpoint -q /ro || if [ -b /dev/pmem0 ]; then mount -o ro,dax=always,noatime /dev/pmem0 /ro; else mount -o ro,noatime /dev/vdb /ro; fi
ov() { local n=$(basename $1); mountpoint -q $2 && return; mkdir -p /var/lib/simvm/$n/{up,wk} $2; chown 1000:1000 /var/lib/simvm/$n/up $2; mount -t overlay overlay -o lowerdir=$1,upperdir=/var/lib/simvm/$n/up,workdir=/var/lib/simvm/$n/wk $2; }
ov /ro/runtimes $H/runtimes
for j in /ro/jc-*; do ov $j $C/${j##*/}; done   # one iOS per image: the iPhone's or the Duo's
chown 1000:1000 /home/sim /home/sim/.cache $C
