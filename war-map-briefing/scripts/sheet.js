// 从成片 MP4 直接抽帧拼联系表（浏览器解码，不依赖 ffmpeg）。由 sheet.mjs 驱动，页面本身不主动执行。
'use strict';
window.contactSheet = async (url, times, opt = {}) => {
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.src = url;
  const wait = (ev, ms, what) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('等待超时：' + what + '（readyState=' + v.readyState + '，error=' + (v.error ? v.error.code : '无') + '）')), ms);
    v.addEventListener(ev, () => { clearTimeout(to); res(); }, { once: true });
  });
  const settle = () => new Promise((res) => {
    let done = false;
    const fin = () => { if (!done) { done = true; res(); } };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(fin);
    setTimeout(fin, 250);
  });
  if (v.readyState < 2) await wait('loadeddata', 20000, '视频首帧');
  const dur = v.duration;
  let list = times;
  if (!list) {
    const n = Math.max(1, opt.n || 10);
    list = [...Array(n).keys()].map((k) => (n === 1 ? 0 : k * Math.max(0, dur - 0.05) / (n - 1)));
  }
  const cols = Math.max(1, Math.min(opt.cols || list.length, list.length));
  const tw = opt.tileW || 216, th = Math.round(tw * v.videoHeight / v.videoWidth);
  const rows = Math.ceil(list.length / cols);
  const c = document.getElementById('s');
  c.width = cols * tw; c.height = rows * th;
  const g = c.getContext('2d');
  g.fillStyle = '#111'; g.fillRect(0, 0, c.width, c.height);
  const picked = [];
  for (let i = 0; i < list.length; i++) {
    const t = Math.min(Math.max(0, list[i]), Math.max(0, dur - 0.001));
    v.currentTime = t;
    if (v.seeking) await wait('seeked', 10000, '定位到 ' + t.toFixed(2) + 's');
    await settle();
    const x = (i % cols) * tw, y = Math.floor(i / cols) * th;
    g.drawImage(v, x, y, tw, th);
    if (opt.label !== false) {
      const s = t.toFixed(1) + 's';
      g.font = '700 11px sans-serif'; g.textBaseline = 'alphabetic';
      g.fillStyle = 'rgba(0,0,0,0.62)'; g.fillRect(x, y + th - 16, 42, 16);
      g.fillStyle = '#fff'; g.fillText(s, x + 4, y + th - 4);
    }
    picked.push(+t.toFixed(3));
  }
  return { dataUrl: (opt.png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', opt.quality || 0.85)), width: c.width, height: c.height, tileW: tw, tileH: th, cols, rows, duration: dur, videoWidth: v.videoWidth, videoHeight: v.videoHeight, times: picked };
};
