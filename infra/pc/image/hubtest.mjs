// In a phone's VM: connects to its hub as Botflow's agent does (packages/host-agent/src/x86/hub.ts), drags the open
// screen for 8 s and times the pictures. node hubtest.mjs TOKEN [duo]
const [token, duo] = process.argv.slice(2);
const q = new URLSearchParams({
  codec: 'h264', w: duo ? '1280' : '880', q: '2', fps: '60', t: token, ...(duo ? { duo: '1', w2: '880' } : {}),
});
const ws = new WebSocket(`ws://127.0.0.1:7380/ws/device-a64-phone1?${q}`);
ws.binaryType = 'arraybuffer';
const pics = [];
let watch = null;
const texts = new Map();
const kinds = {};
ws.onmessage = (e) => {
  if (typeof e.data === 'string') {
    const m = JSON.parse(e.data);
    if (!texts.has(m.t)) texts.set(m.t, e.data.slice(0, 260));
    return;
  }
  const v = new DataView(e.data);
  const k = v.getUint8(0);
  kinds[`${k}: ${v.getUint16(2, true)}x${v.getUint16(4, true)}`] ??= [0, 0];
  kinds[`${k}: ${v.getUint16(2, true)}x${v.getUint16(4, true)}`][v.getUint8(1)]++;
  if (watch?.kind === k && e.data.byteLength > 9000) watch.at.push(Math.round(performance.now() - watch.from));
  if (k === 1) pics.push([performance.now(), e.data.byteLength]);
};
ws.onclose = (e) => console.log('closed', e.code, e.reason);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('refused')))));
const send = (m) => ws.send(JSON.stringify(m));
// the Duo's inner picture lies on its side: along the list is across the picture
const touch = (p, x, y) => send(duo ? { t: 'touch', p, x: y, y: x, s: 'inner' } : { t: 'touch', p, x, y });
send({ t: 'key-frame' });
await wait(1500);
const drag = async (ms) => {
  touch('down', 0.5, 0.7);
  const t0 = performance.now();
  let y = 0.7;
  while (performance.now() - t0 < ms) {
    const f = ((performance.now() - t0) % 1600) / 1600;
    y = f < 0.5 ? 0.7 - f * 0.9 : 0.25 + (f - 0.5) * 0.9;
    touch('move', 0.5, y);
    await wait(8);
  }
  touch('up', 0.5, y);
};
for (const round of ['first', 'second']) {
  const from = performance.now();
  await drag(8000);
  const t = pics.filter(([a]) => a > from);
  const gaps = t.slice(1).map(([a], i) => a - t[i][0]).sort((a, b) => a - b);
  const g = (p) => Math.round(gaps[Math.floor(gaps.length * p)] ?? 0);
  console.log(round, 'drag: fps', (t.length / 8).toFixed(1), 'gap median', g(0.5), '95%', g(0.95), 'worst', g(0.999), 'over 50 ms', gaps.filter((x) => x > 50).length);
  await wait(1200);
}
if (duo) {
  const { execSync } = await import('node:child_process');
  const sock = `${process.env.HOME}/.local/share/x86sim/var/device-a64-phone1/data/simhid.sock`;
  for (const [name, angle, kind] of [['shut', 0, 17], ['open', 180, 1], ['shut', 0, 17], ['open', 180, 1]]) {
    const from = performance.now();
    watch = { kind, from, at: [] };
    execSync(`printf 'hinge ${angle} 430\\n' | timeout 1 socat -t0.2 - UNIX-CONNECT:${sock}`);
    await wait(7000);
    console.log(name, 'first big pictures on the new screen after ms:', watch.at.slice(0, 4).join(' '));
  }
}
console.log('pictures', JSON.stringify(kinds));
for (const [, v] of texts) console.log('text', v);
process.exit();
