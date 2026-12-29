# Run as sim in the VM "gold": what a session does first is done here once, so that the copies' first time is not the slow one
# (the phone's code is translated for this processor as it is first used, and the result is in every copy's memory).
X="x86sim --phone phone1"; D=$HOME/warmup; mkdir -p $D; tar xzf /tmp/w.tgz -C $D   # kept: see X86Session.warmUp
B=com.botflow.hostcheck; H=$HOME/.local/share/x86sim/var/device-a64-phone1/data/simhid.sock
say() { printf "$1\\n" | timeout 2 socat -t1 - UNIX-CONNECT:$H; }
[ "$KIND" = duo ] && duo-sdk $D/HostCheck.app
for i in 1 2; do $X install $D/HostCheck.app | tail -c 80; $X launch --terminate-running-process $B; sleep 5; done
scroll() { for i in 1 2 3 4 5 6; do $X swipe 200 640 200 260 250; $X swipe 200 260 200 640 250; done >/dev/null; echo scrolled; }   # a list's first scroll
fold() { say "hinge 0 430"; sleep 6; say "hinge 180 430"; sleep 6; }
turn() { say "orientation landscapeLeft"; sleep 4; say "orientation portrait"; sleep 4; }
if [ "$KIND" = duo ]; then for i in 1 2 3; do fold; turn; echo "folded and turned: $i"; done; fi
$X home; sleep 2; $X uninstall $B; $X launch com.apple.Preferences; sleep 4; scroll; $X home; sleep 3; $X home; sleep 4   # (the second press: back to the first page)
if [ "$KIND" = duo ]; then for i in 1 2; do fold; turn; echo "home folded and turned: $i"; done; $X home; sleep 3; fi
$X snapshot --compact | tail -c 160; x86sim aot --device phone1 sim status | tail -1
