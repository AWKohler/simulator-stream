# Run as sim in the VM "gold": one install, launch and removal, so that the copies' first is not slow.
X="x86sim --phone phone1"; D=$HOME/warmup; mkdir -p $D; tar xzf /tmp/w.tgz -C $D   # kept: see X86Session.warmUp
for i in 1 2; do $X install $D/HostCheck.app | tail -c 80; $X launch --terminate-running-process com.botflow.hostcheck; sleep 5; done
$X home; sleep 2; $X uninstall com.botflow.hostcheck; $X launch com.apple.Preferences; sleep 4; $X home; sleep 3; $X home; sleep 4   # (the second press: back to the first page)
$X snapshot --compact | tail -c 160; x86sim aot --device phone1 sim status | tail -1
