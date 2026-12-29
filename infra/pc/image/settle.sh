# Run as sim in the VM "gold", last: iOS does its after-boot housekeeping (Wallet, search, music library...) for some minutes.
# Frozen before that, every copy does it again, all about a minute after they start. Wait until it is over: 5 minutes of uptime, then 40 quiet seconds.
X="x86sim --phone phone1"; Q=0; N=$(nproc)
busy() { awk '/^cpu /{print $2+$3+$4+$7+$8}' /proc/stat; }
while up=$(cut -d. -f1 /proc/uptime); [ $up -lt 900 ]; do
  a=$(busy); sleep 10; c=$((($(busy)-a)/10)); [ $c -lt 45 ] && Q=$((Q+1)) || Q=0   # percent of one core
  echo "settling: up ${up}s, ${c}% of a core"; [ $up -gt 300 ] && [ $Q -ge 4 ] && break
done
$X snapshot --compact | tail -c 160; x86sim aot --device phone1 sim status | tail -1
