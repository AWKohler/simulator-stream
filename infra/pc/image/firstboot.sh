cd ~/simvm/run; rm -f first.*
cat > first.json <<J
{"boot-source":{"kernel_image_path":"$HOME/simvm/bin/vmlinux","boot_args":"console=ttyS0 reboot=k panic=1 pci=off root=/dev/vda rw init=/simvm-setup.sh"},
"drives":[{"drive_id":"root","path_on_host":"$HOME/simvm/img/root.ext4","is_root_device":true,"is_read_only":false}],
"machine-config":{"vcpu_count":4,"mem_size_mib":2048}}
J
time timeout 100 ~/simvm/bin/firecracker --no-api --config-file first.json < /dev/null > first.log 2>&1; echo rc=$?; tail -25 first.log | cut -c1-220
