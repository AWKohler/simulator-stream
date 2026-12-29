#!/bin/bash
# first boot only: install packages with no network, then power off
export PATH=/usr/sbin:/usr/bin:/sbin:/bin DEBIAN_FRONTEND=noninteractive
mount -o remount,rw /; mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev 2>/dev/null; mkdir -p /dev/pts; mount -t devpts devpts /dev/pts; mount -t tmpfs tmpfs /run; mount -t tmpfs tmpfs /tmp
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d; chmod 755 /usr/sbin/policy-rc.d
dpkg --force-confold --unpack /opt/debs/*.deb > /var/log/simvm-setup.log 2>&1
dpkg --force-confold --configure -a >> /var/log/simvm-setup.log 2>&1
dpkg --force-confold --configure -a >> /var/log/simvm-setup.log 2>&1 && echo SETUP-PACKAGES-OK
tail -5 /var/log/simvm-setup.log
rm -rf /opt/debs /usr/sbin/policy-rc.d
id sim >/dev/null 2>&1 || useradd -u 1000 -U -s /bin/bash -d /home/sim -M sim
touch /var/lib/systemd/linger/sim; echo phone > /etc/hostname; : > /etc/machine-id
for u in cloud-init.service cloud-init-local.service cloud-config.service cloud-final.service snapd.service snapd.socket snapd.seeded.service apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service systemd-networkd-wait-online.service ssh.service ssh.socket multipathd.service multipathd.socket motd-news.timer fwupd-refresh.timer e2scrub_all.timer man-db.timer systemd-timesyncd.service; do ln -sfn /dev/null /etc/systemd/system/$u; done
passwd -l root >/dev/null; sync; echo SETUP-DONE
mount -o remount,ro /; echo 1 > /proc/sys/kernel/sysrq; echo o > /proc/sysrq-trigger; sleep 5; reboot -f
