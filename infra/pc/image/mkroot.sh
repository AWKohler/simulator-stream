set -e
cd ~/simvm/build
K=7.0.0-44-generic
# verify every package against apt's signed index before it goes in
P="socat libvulkan1 mesa-vulkan-drivers vulkan-tools ffmpeg tesseract-ocr libpam-systemd dbus-user-session uidmap iproute2 iptables ca-certificates zstd unzip file jq procps strace"
apt-get -o Dir::State::status=$PWD/rootfs/var/lib/dpkg/status -o Dir::Cache=$PWD/aptcache -o Debug::NoLocking=1 -o APT::Install-Recommends=0 -o Acquire::ForceHash=SHA256 --print-uris -y install $P 2>/dev/null | grep "^'" | sed "s/^'\([^']*\)' \([^ ]*\) \([0-9]*\) SHA256:\(.*\)/\4 \1/" | while read h u; do echo "$h  debs/${u##*/}"; done > sums
wc -l < sums; sha256sum -c --quiet sums && echo "packages verified"
R=rootfs
fakeroot -i rootfs.state -s rootfs.state bash -e <<F
mkdir -p $R/opt/debs $R/ro $R/home/sim/.local/share/x86sim $R/home/sim/.local/bin $R/home/sim/.cache/x86sim $R/var/lib/systemd/linger
cp debs/*.deb $R/opt/debs/
rm -rf $R/usr/lib/modules/$K; mkdir -p $R/usr/lib/modules; cp -a kmod/lib/modules/$K $R/usr/lib/modules/
chown -R 0:0 $R/usr/lib/modules $R/opt/debs
depmod -b $R $K
cp -a ~/.local/share/x86sim/app $R/home/sim/.local/share/x86sim/
for l in cli host linux tests tools; do ln -sfn app/0.17.0/\$l $R/home/sim/.local/share/x86sim/\$l; done
ln -sfn app/0.17.0/darling-userns $R/home/sim/.local/share/x86sim/darling-prefix
echo '{"done_version":"0.17.0"}' > $R/home/sim/.local/share/x86sim/setup.json
mkdir -p $R/home/sim/.local/share/x86sim/runtimes
cp ~/simvm/files/setup.sh $R/simvm-setup.sh; chmod 755 $R/simvm-setup.sh
cp -r ~/simvm/files/etc/. $R/etc/
cp ~/simvm/files/mounts.sh $R/usr/local/sbin/simvm-mounts; chmod 755 $R/usr/local/sbin/simvm-mounts
chown -R 1000:1000 $R/home/sim
rm -f ~/simvm/img/root.ext4; mkdir -p ~/simvm/img; truncate -s 16G ~/simvm/img/root.ext4
mkfs.ext4 -q -F -m 0 -L simroot -d $R ~/simvm/img/root.ext4
F
ls -las ~/simvm/img/root.ext4
