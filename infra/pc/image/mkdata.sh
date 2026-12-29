set -e
cd ~/simvm/build
find data/runtimes -type d -path "*LaunchAngels*" -name ".x86sim-*" -prune -print -exec rm -rf {} +
mkdir -p ~/simvm/img; rm -f ~/simvm/img/ios.ext4; truncate -s 40G ~/simvm/img/ios.ext4
time mkfs.ext4 -q -F -b 4096 -m 0 -O ^has_journal -N 900000 -L simios -E root_owner=1000:1000 -d data ~/simvm/img/ios.ext4
ls -las ~/simvm/img; echo DONE
