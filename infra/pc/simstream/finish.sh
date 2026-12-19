#!/bin/bash
# The whole first installation in one go, run on the PC:  sudo bash ~/simvm/files/simstream/finish.sh
# Services, the Duo's iOS image, both phone snapshots, the app. About fifteen minutes; safe to run again. Log: ~/simvm/finish.log
set -euo pipefail
[[ $EUID == 0 ]] || { echo "run it with sudo"; exit 1; }
U=ai-club-pc; H=/home/$U/simvm; C=/usr/local/lib/simvm/simvmctl; O=/opt/simstream; D=/var/lib/simvm
exec > >(tee -a $H/finish.log) 2>&1
trap 'echo "STOPPED at line $LINENO. Nothing else was changed; run it again after fixing the cause."' ERR
step() { echo; echo "== $* ($(date +%T))"; }
step "stop the trial copy that runs under $U"
for u in dev-agent dev-tunnel dev-sctl dev-ctl; do runuser -u $U -- env XDG_RUNTIME_DIR=/run/user/$(id -u $U) systemctl --user stop $u 2>/dev/null || true; done
step "services"; bash $H/files/simstream/install.sh
step "the simulator host's code"
install -d -o $U -g $U $O/releases
if [[ ! -e $O/current ]]; then
  [[ -x $O/node/bin/node ]] || cp -a $H/node $O/node
  rm -rf $O/releases/first; cp -a $H/app $O/releases/first; ln -sfn releases/first $O/current; chown -hR $U:$U $O
fi
step "iOS image for the iPhone Duo"; [[ -f $D/base/ios-duo.ext4 ]] || $C import duo < $H/img/ios-duo.ext4
for k in iphone duo; do
  step "phone snapshot: $k"; [[ -f $D/gold/$k/meta && -f $D/gold/$k/.made ]] || { runuser -u $U -- bash $H/files/host/make-gold.sh $k; touch $D/gold/$k/.made; }
done
step "start"; systemctl restart simstream-controller simstream-agent
for i in $(seq 60); do sleep 1; curl -s -m 2 http://127.0.0.1:8480/health | grep -q iPhone-Duo.*aiclub-pc-1.*iPhone-Duo && break; done
curl -s http://127.0.0.1:8480/health; echo; systemctl is-active simstream-controller simstream-agent simstream-tunnel simvm-ctl.socket
curl -s -m 10 -o /dev/null -w 'https://sim-pc.botflow-site.app: %{http_code}\n' https://sim-pc.botflow-site.app/health || true
step DONE
