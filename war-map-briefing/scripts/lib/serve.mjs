// 零依赖本地静态服务：/engine → 引擎目录，/ep → 单集目录，/out → 成片目录（可缺省）
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.otf': 'font/otf', '.mp4': 'video/mp4',
};

export async function serve({ engineDir, epDir, outDir, receiveFrame }) {
  const roots = [['/engine/', engineDir], ['/ep/', epDir]];
  if (outDir) roots.push(['/out/', outDir]);
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    if (receiveFrame && rel === receiveFrame.path && req.method === 'POST') {
      receiveFrame.write(req, res);
      return;
    }
    const hit = roots.find(([p]) => rel.startsWith(p));
    if (!hit) { res.writeHead(404); res.end('not found'); return; }
    const root = path.resolve(hit[1]), file = path.resolve(root, rel.slice(hit[0].length));
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
      const head = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'accept-ranges': 'bytes' };
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
        const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
        if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': 'bytes */' + st.size }); res.end(); return; }
        res.writeHead(206, { ...head, 'content-range': 'bytes ' + start + '-' + end + '/' + st.size, 'content-length': end - start + 1 });
        fs.createReadStream(file, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...head, 'content-length': st.size });
        fs.createReadStream(file).pipe(res);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => server.close() };
}
