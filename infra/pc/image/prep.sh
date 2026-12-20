# Run as root in the VM "gold" (simvmctl sh gold "KIND=duo; $(cat prep.sh)"): one booted phone, ready to be copied.
MODEL="iPhone 17 Pro"; [ "$KIND" = duo ] && MODEL="iPhone Duo"
H=/home/sim/.local/share/x86sim; D=$H/var/device-a64-phone1
sim() { su - sim -c "$1"; }
/usr/local/sbin/simvm-mounts || echo MOUNTS-FAILED
if [ "$KIND" = duo ]; then
  # the streams and touches use the inner screen's own framebuffer, as on the Macs: nothing is turned on the way
  f=$(readlink -f $H/cli/lib)/devicetype-iphone19,4.json
  python3 - "$f" <<'P'
import json,sys
d=json.load(open(sys.argv[1]))
def w(o):
    if isinstance(o,dict):
        for k,v in o.items():
            if k=="nativeRotation": o[k]=0
            else: w(v)
    elif isinstance(o,list): [w(v) for v in o]
w(d); json.dump(d,open(sys.argv[1],"w"),indent=1)
P
  install -d -o sim -g sim $H/devicemodels; : > $H/devicemodels/V68.usdz   # "has Apple's 3D model": streams both screens at once
  [ "$(cat $D/model 2>/dev/null)" = "iPhone Duo" ] || { sim "x86sim device delete phone1 --stop >/dev/null 2>&1"; rm -rf $D; }
fi
[ -d $D ] || sim "x86sim device create --model '$MODEL' phone1 | tail -1; x86sim gpu phone1 set cpu | tail -1; x86sim aot --device phone1 features preset lean | tail -1; x86sim --phone phone1 fidelity fast | tail -1"
if [ "$KIND" = duo ]; then
  # "fast" also halves nothing here but the inner screen's scale (2x: every app a third smaller than on a Mac), so only its
  # cheaper effects are kept. The wallpaper runs: without it the home screen is grey after the first fold.
  echo high > $D/fidelity; chown sim: $D/fidelity; sim "x86sim aot --device phone1 features set wallpaper on | tail -1"
fi
# the hub turns its stream by this file; the client turns the picture itself, so it is never written
install -d -o sim -g sim $D/data; rm -f $D/data/orientation*; install -d $D/data/orientation.tmp
[ -z "$ZONE" ] || { echo "$ZONE" > $D/timezone; chown sim: $D/timezone; }   # the clock: as the host's, like a Mac's simulator
# a line each time round: simvmctl gives up on a VM that says nothing for 100 s, and a new Duo's first boot can take longer
boot() {
  sim "(setsid x86sim aot --device phone1 sim start > ~/start.log 2>&1 &)"; T=$(date +%s); UP=
  while [ $(($(date +%s)-T)) -lt 420 ]; do
    sleep 2; L=$(sim "timeout 30 x86sim aot --device phone1 sim status" | tail -1); echo "$(($(date +%s)-T))s $L"
    case "$L" in *"  home"*) UP=1; break;; esac
  done
}
boot
# widgets are off (750 MB a phone): taken off the home screen, where each would be an empty white box
P=$D/data/Library/SpringBoard/IconState.plist
if [ -n "$UP" ]; then
  sleep 5; sim "x86sim aot --device phone1 sim stop | tail -1"
  echo "widgets taken off: $(sim "no-widgets $P")"; boot
fi
[ -n "$UP" ] || { echo "NOT-BOOTED"; tail -5 /home/sim/start.log; }
echo "boot $(($(date +%s)-T))s"; sim "x86sim aot --device phone1 sim status | tail -1; x86sim serve --bg >/dev/null 2>&1; x86sim serve link --control --phone phone1 --ttl 1m | grep -q 't=' && echo serving || echo NOT-SERVING; rm -f ~/start.log"
if [ "$KIND" = duo ]; then sim "printf 'hinge 180 400\\norientation portrait\\n' | timeout 3 socat -t2 - UNIX-CONNECT:$D/data/simhid.sock"; sleep 4; fi   # sessions begin with it open
systemctl --failed --no-legend
