A=/home/sim/.local/share/x86sim/app/$(cat /home/sim/.local/share/x86sim/version)   # written by make-gold.sh
export X86SIM_APP=$A
export X86SIM_DARLING_MODE=userns
export X86SIM_VERSION=${A##*/}
export X86SIM_DARLING_ID=$(cat $A/DARLING_ID)
export X86SIM_ROOT=/home/sim/.local/share/x86sim
export X86SIM_SCRATCH=/home/sim/.cache/x86sim
export X86SIM_DEVICE=/home/sim/.local/share/x86sim/var/device-a64
export X86SIM_DARLING=/home/sim/.local/share/x86sim/darling-prefix/bin/darling
export SIMFB_RING_LINUX=/dev/shm/x86sim-a64-simfb.ring
export X86SIM_DPREFIX=/home/sim/.darling
export X86SIM_PREFIX=/home/sim/.local/share/x86sim/darling-prefix
export X86SIM_DVIEW=/Volumes/SystemRoot
export X86SIM_STATE=/home/sim/.local/share/x86sim/var/run
export X86SIM_MTLVK=/home/sim/.local/share/x86sim/linux/mtlvk/target/release/mtlvk
export X86SIM_ARCH=arm64
export X86SIM_RUNTIME=$(echo /ro/runtimes/ios-*-arm64 | sed s,^/ro,/home/sim/.local/share/x86sim,)/RuntimeRoot
export PATH=/home/sim/.local/bin:$PATH:$A/bin XDG_RUNTIME_DIR=/run/user/1000 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
