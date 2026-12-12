/**
 * Browser half of the image-generation progress stream.
 *
 * Connects to the dbgserver's read-only /ojihan-progress WebSocket and forwards
 * every gen_progress message to the global Gen controller. It is separate from
 * the RPC socket, so it cannot become the RPC target.
 *
 * Only runs on local hosts; the dbgserver binds to loopback.
 */

let started = false;
let ws = null;
let retry = null;
let backoff = 1000;

function isLocalHost() {
  let h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

function config() {
  let host = '127.0.0.1';
  let port = 8783;
  try {
    let q = new URLSearchParams(location.search || '');
    if (q.get('dbgHost')) host = q.get('dbgHost');
    if (q.get('dbgPort')) port = Number(q.get('dbgPort')) || port;
  } catch {}
  try {
    host = localStorage.getItem('ojihanDbgHost') || host;
    port = Number(localStorage.getItem('ojihanDbgPort')) || port;
  } catch {}
  return { host, port };
}

function connect() {
  if (!started || ws) return;
  let { host, port } = config();
  let socket;
  try {
    socket = new WebSocket(`ws://${host}:${port}/ojihan-progress`);
  } catch {
    return schedule();
  }
  ws = socket;
  socket.addEventListener('open', () => { backoff = 1000; });
  socket.addEventListener('message', ev => {
    let msg;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (msg.type !== 'gen_progress') return;
    try { Promise.resolve(globalThis.post?.('gen.progress', msg)).catch(() => {}); } catch {}
  });
  socket.addEventListener('close', () => {
    if (ws === socket) ws = null;
    schedule();
  });
  socket.addEventListener('error', () => {});
}

function schedule() {
  if (!started || retry) return;
  retry = setTimeout(() => {
    retry = null;
    backoff = Math.min(backoff * 1.5, 10000);
    connect();
  }, backoff);
}

export function startGenProgress() {
  if (started || !isLocalHost()) return;
  started = true;
  connect();
}
