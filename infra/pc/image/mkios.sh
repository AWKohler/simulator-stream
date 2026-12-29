#!/bin/bash
# mkios.sh iphone|duo: the read-only iOS disk for the phones, from this computer's own x86sim (its iOS and its pre-translated image).
# Then: sudo simvmctl import KIND < ~/simvm/img/ios-KIND.ext4, and make-gold.sh KIND.
set -e; K=$1; B=24B8117; [ "$K" = duo ] && B=24B91016s
R=~/.local/share/x86sim/runtimes; J=~/.cache/x86sim/jc-$B; W=$(mktemp -d ~/simvm/build-$K.XXXX); mkdir -p $W/data/runtimes $W/data/jc-$B ~/simvm/img
# hard links: the files stay where they are. Not the marks this computer's own phones leave in LaunchAngels.
for d in geo-seed $(cd $R; echo ios-*-$B-arm64); do rsync -a --exclude ".x86sim-*" --link-dest=$R/$d $R/$d/ $W/data/runtimes/$d/; done
# only the newest pre-translated image and what belongs to it
A=$(ls -t $J/*.aot | head -1); P=$(basename $A .aot)
cp -a $J/$P.* $J/aot $J/placement.txt $W/data/jc-$B/; [ ! -d $J/stubs ] || cp -a $J/stubs $W/data/jc-$B/
I=~/simvm/img/ios-$K.ext4; : > $I; truncate -s 40G $I
mkfs.ext4 -q -F -b 4096 -m 0 -O ^has_journal -N 900000 -L simios -E root_owner=1000:1000 -d $W/data $I
echo "work folder: $W"; ls -las $I
