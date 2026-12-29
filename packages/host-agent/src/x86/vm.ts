// The sealed VM behind one session on a PC host.
//
// Each session gets its own Firecracker microVM with one simulated iPhone (or
// iPhone Duo) in it, running under x86sim. A small root service on the host
// (simvm-ctl.socket, infra/pc/) makes and destroys them; this process may only
// ask it to, and may open the VM's vsock. Everything that comes back out of a
// VM was produced next to a stranger's app: it is data, capped in size, and
// never runs or names a path here.
import net from 'node:net';
import type { Duplex } from 'node:stream';

const CTL_SOCKET = process.env.SIMVM_CTL_SOCKET ?? '/run/simvm-ctl.sock';
/** Ports the VM listens on: a root shell, and x86sim's hub. */
const SHELL_PORT = 1024;
export const HUB_PORT = 7380;

export type VmKind = 'iphone' | 'duo';

interface CtlReply {
  ok: boolean;
  error?: string;
  socket?: string;
  ms?: number;
  kinds?: string[];
}

/** One request to the root service: `new ID KIND`, `rm ID`, `clean`, `kinds`. */
export function vmctl(request: string, timeoutMs = 60_000): Promise<CtlReply> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(CTL_SOCKET);
    let reply = '';
    const fail = (e: Error): void => {
      socket.destroy();
      reject(e);
    };
    socket.setTimeout(timeoutMs, () => fail(new Error(`VM service: no answer to "${request.split(' ')[0]}"`)));
    socket.on('connect', () => socket.write(`${request}\n`));
    socket.on('data', (d) => {
      reply += d.toString('utf8');
      if (reply.length > 4096) fail(new Error('VM service: bad answer'));
    });
    socket.on('error', (e) => fail(new Error(`VM service: ${e.message}`)));
    socket.on('end', () => {
      socket.destroy();
      try {
        resolve(JSON.parse(reply) as CtlReply);
      } catch {
        reject(new Error('VM service: bad answer'));
      }
    });
  });
}

/** A connection to a port inside the VM, over Firecracker's vsock socket. */
export function connectGuest(vsock: string, port: number, timeoutMs = 10_000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(vsock);
    let head = Buffer.alloc(0);
    const fail = (e: Error): void => {
      socket.destroy();
      reject(e);
    };
    const onData = (d: Buffer): void => {
      head = Buffer.concat([head, d]);
      const end = head.indexOf(10);
      if (end < 0) {
        if (head.length > 64) fail(new Error('VM: bad greeting'));
        return;
      }
      if (!head.subarray(0, 3).equals(Buffer.from('OK '))) return fail(new Error('VM: not listening'));
      socket.off('data', onData);
      socket.off('error', fail);
      socket.off('close', closed);
      socket.setTimeout(0);
      socket.removeAllListeners('timeout');
      socket.pause();
      if (head.length > end + 1) socket.unshift(head.subarray(end + 1));
      resolve(socket);
    };
    const closed = (): void => fail(new Error('VM: connection closed'));
    socket.setTimeout(timeoutMs, () => fail(new Error('VM: connection timed out')));
    socket.on('connect', () => socket.write(`CONNECT ${port}\n`));
    socket.on('data', onData);
    socket.on('error', fail);
    socket.on('close', closed);
  });
}

/**
 * Run a script in the VM as the phone's user. Resolves with its exit code and
 * at most `maxBytes` of output. `file` is put at a path in the VM first.
 * The script is ours: nothing from a user or an app may be pasted into it
 * except values checked against a narrow pattern by the caller.
 */
export async function runInGuest(
  vsock: string,
  script: string,
  opts: { timeoutMs?: number; maxBytes?: number; file?: { path: string; data: Buffer } } = {},
): Promise<{ code: number; out: string }> {
  const { timeoutMs = 60_000, maxBytes = 64 * 1024, file } = opts;
  const socket = await connectGuest(vsock, SHELL_PORT);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let sentFile = !file;
    const finish = (e?: Error): void => {
      clearTimeout(timer);
      socket.destroy();
      if (e) return reject(e);
      const out = Buffer.concat(chunks).toString('utf8');
      const m = /__rc=(\d{1,3})\s*$/.exec(out);
      resolve({ code: m ? Number(m[1]) : -1, out: out.replace(/\s*__rc=\d{1,3}\s*$/, '').replace(/^GO\n/, '') });
    };
    const timer = setTimeout(() => finish(new Error('VM: command timed out')), timeoutMs);
    const body = `su - sim -c 'bash -s' <<'SIMEOF' 2>&1\n${script}\nSIMEOF\necho; echo "__rc=$?"; exit\n`.replace(
      // (the exit code is the script's, not echo's)
      'echo; echo "__rc=$?"',
      'r=$?; echo; echo "__rc=$r"',
    );
    socket.on('data', (d: Buffer) => {
      bytes += d.length;
      if (bytes <= maxBytes) chunks.push(d);
      if (!sentFile && file) {
        if (!Buffer.concat(chunks).includes('GO\n')) return;
        sentFile = true;
        socket.write(file.data);
        socket.write(body);
      }
    });
    socket.on('error', (e) => finish(e));
    socket.on('end', () => finish());
    socket.on('close', () => finish());
    // bash takes its script from this pipe a byte at a time, so `head` gets
    // exactly the bytes that follow the line it is on.
    if (file) socket.write(`echo GO; head -c ${file.data.length} > ${file.path}; chown sim ${file.path}\n`);
    else socket.write(body);
    socket.resume();
  });
}

/** The phone's own input socket in the VM, one command per line. */
export async function openInputLine(vsock: string): Promise<Duplex> {
  const socket = await connectGuest(vsock, SHELL_PORT);
  socket.write('exec socat -u STDIN UNIX-CONNECT:/home/sim/.local/share/x86sim/var/device-a64-phone1/data/simhid.sock\n');
  socket.resume();
  return socket;
}
