// 成片自检：浏览器把 MP4 解回画面，与引擎同帧逐像素比较（由 verify.mjs 驱动，页面本身不主动执行）
window.checkVideo = async (url, frames, fps, base = 0) => {
  const source = document.getElementById('c');
  const W = source.width, H = source.height, ctx = source.getContext('2d');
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
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  const out = { duration: v.duration, width: v.videoWidth, height: v.videoHeight, frames: [] };
  for (const i of frames) {
    v.currentTime = Math.min((i - base + 0.5) / fps, Math.max(0, v.duration - 0.001));
    if (v.seeking) await wait('seeked', 10000, '定位到第 ' + i + ' 帧');
    await settle();
    g.drawImage(v, 0, 0, W, H);
    const a = g.getImageData(0, 0, W, H).data;
    window.renderFrame(i / fps);
    const b = ctx.getImageData(0, 0, W, H).data;
    let sum = 0;
    for (let k = 0; k < a.length; k += 4) sum += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]);
    out.frames.push({ frame: i, diff: +(sum / (a.length / 4) / 3).toFixed(2) });
  }
  return out;
};
