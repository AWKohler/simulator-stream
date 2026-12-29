#!/bin/bash
# Removes the simulator services; the VM host itself stays (its own uninstall.sh removes that)
[[ $EUID == 0 ]] || exit 1
systemctl disable --now simstream-tunnel simstream-agent simstream-controller simstream-deploy.path simvm-ctl.socket simvm-clean
/usr/local/lib/simvm/simvmctl clean
rm -rf /etc/systemd/system/{simstream-*,simvm-ctl*,simvm-clean*} /etc/simstream /opt/simstream; systemctl daemon-reload; userdel simstream
