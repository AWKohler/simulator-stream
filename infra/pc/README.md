# The PC simulator host

A Linux PC (the AI club PC: Ryzen 5800X, 64 GB) that adds iPhone and iPhone Duo simulators to the fleet. It is not Apple hardware: the simulator runs under [x86sim](https://github.com/x86sim/x86sim), one phone in one sealed Firecracker VM. It compiles nothing. Apps are built on the Mac, in its macOS build VM, and only the finished `.app` comes here.

```
Botflow ── https/wss ── Cloudflare tunnel ── controller :8480 ── agent (packages/host-agent/src/x86)
                                                                   │  one VM per session: simvmctl, over /run/simvm-ctl.sock
                                                                   │  video, touches, installs: the VM's vsock
                                                                   └─ builds: POST https://sim.botflow-site.app/api/device-builds
```

- Public address: `https://sim-pc.botflow-site.app`. The tunnel passes only `/health`, `/api/` and `/ws/session/`.
- 16 slots. An iPhone takes one, an iPhone Duo two (`SIM_DUO_COST`). The controller counts them, and `simvmctl` refuses a VM past 16 by itself.
- No iPad, no camera, no device or App Store builds.
- A VM reaches only the sites in `/etc/sandbox-host/egress.json`. The Macs allow the whole public internet.

## Parts

| Path | What |
| --- | --- |
| `host/` | root side: VMs (`simvmctl`), firewall, allowed sites |
| `image/` | what is inside a phone's VM |
| `simstream/` | the services: controller, agent, tunnel |
| `packages/host-agent/src/x86/` | the agent |

## Daily use

```sh
infra/pc/simstream/deploy.sh            # put this checkout on the PC; ends running sessions; no sudo
ssh aiclub systemctl status simstream-{controller,agent,tunnel}
ssh aiclub journalctl -u simstream-agent -f
ssh aiclub sudo simvmctl ls             # running VMs
curl https://sim-pc.botflow-site.app/health
```

Everything starts by itself after a reboot.

## New phone images

Sessions are copies of a snapshot of a booted phone. To remake one (6 to 8 minutes, most of it waiting until iOS has done its after-boot housekeeping, so that the copies do not all do it again; running sessions keep the old one):

```sh
ssh aiclub ~/simvm/files/host/make-gold.sh iphone    # or duo
```

To take a new iOS version: `sudo simvmctl import iphone < ios-iphone.ext4`, then the above. `image/mkdata.sh` makes the ext4 from an x86sim installation.

## Installing

`host/install.sh`, then `simstream/finish.sh`, as root (it runs `install.sh`, makes both phone snapshots and starts everything). It takes its secrets once from `~/simvm/secrets/`: `controller.env` (`HOST_TOKEN`, `SIM_PLATFORM_TOKEN`), `agent.env` (`HOST_TOKEN`, `SIM_BUILD_TOKEN`), `tunnel.json`, `tunnel.yml`. The Mac's controller needs the same `SIM_BUILD_TOKEN` in its `.env`; that token can start and read simulator builds and nothing else. `simstream/uninstall.sh` undoes it.
