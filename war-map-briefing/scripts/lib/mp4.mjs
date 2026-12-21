// 零依赖 MP4（H.264/AVC）封装：把 WebCodecs 输出的 AVCC 样本写成 faststart（moov 在前）的 MP4
import fs from 'node:fs';

const u8 = (...v) => Buffer.from(v);
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const str = (s) => Buffer.from(s, 'latin1');
const zeros = (n) => Buffer.alloc(n);
const cat = (...parts) => Buffer.concat(parts.flat());
const box = (type, ...parts) => {
  const body = cat(...parts), b = Buffer.alloc(8);
  b.writeUInt32BE(body.length + 8, 0); b.write(type, 4, 'latin1');
  return cat(b, body);
};
const full = (type, version, flags, ...parts) => box(type, u8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
const MATRIX = cat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));

const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };
const TRANSFER = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 };
const COLOR_MATRIX = { bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

function moov({ width, height, timescale, delta, avcC, samples, colr, offset }) {
  const n = samples.length, duration = n * delta;
  const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u32(0x10000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2));
  const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(duration), zeros(8), zeros(8), MATRIX, u32(width * 65536), u32(height * 65536));
  const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0));
  const hdlr = full('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('VideoHandler\0'));
  const vmhd = full('vmhd', 0, 1, u16(0), zeros(6));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
  const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), zeros(32), u16(0x0018), u16(0xffff),
    box('avcC', avcC),
    colr ? box('colr', str('nclx'), u16(colr[0]), u16(colr[1]), u16(colr[2]), u8(colr[3] ? 0x80 : 0)) : Buffer.alloc(0),
    box('pasp', u32(1), u32(1)));
  const stsd = full('stsd', 0, 0, u32(1), avc1);
  const stts = full('stts', 0, 0, u32(1), u32(n), u32(delta));
  const keys = samples.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean);
  const stss = full('stss', 0, 0, u32(keys.length), ...keys.map(u32));
  const stsc = full('stsc', 0, 0, u32(1), u32(1), u32(n), u32(1));
  const stsz = full('stsz', 0, 0, u32(0), u32(n), ...samples.map((s) => u32(s.size)));
  const stco = full('stco', 0, 0, u32(1), u32(offset));
  return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', vmhd, dinf, box('stbl', stsd, stts, stss, stsc, stsz, stco)))));
}

// tmp 是按解码顺序写好的样本流；out 是最终 MP4。colorSpace 形如 { primaries, transfer, matrix, fullRange }
export function writeMp4({ out, tmp, width, height, fps, avcC, samples, colorSpace }) {
  const payload = fs.statSync(tmp).size;
  const want = samples.reduce((s, x) => s + x.size, 0);
  if (payload !== want) throw new Error('样本流长度与样本表不一致：' + payload + ' ≠ ' + want);
  const c = colorSpace || {};
  const colr = PRIMARIES[c.primaries] && TRANSFER[c.transfer] && COLOR_MATRIX[c.matrix] ? [PRIMARIES[c.primaries], TRANSFER[c.transfer], COLOR_MATRIX[c.matrix], !!c.fullRange] : null;
  const args = { width, height, timescale: fps * 1000, delta: 1000, avcC, samples, colr };
  const ftyp = box('ftyp', str('isom'), u32(0x200), str('isomiso2avc1mp41'));
  const base = ftyp.length + moov({ ...args, offset: 0 }).length + 8;
  const mdat = Buffer.alloc(8);
  mdat.writeUInt32BE(base + payload, 0); mdat.write('mdat', 4, 'latin1');
  const o = fs.openSync(out, 'w');
  try {
    fs.writeSync(o, cat(ftyp, moov({ ...args, offset: base }), mdat));
    const i = fs.openSync(tmp, 'r'), buf = Buffer.alloc(4 << 20);
    try { for (let p = 0; p < payload;) { const k = fs.readSync(i, buf, 0, Math.min(buf.length, payload - p), p); if (k <= 0) throw new Error('样本流读取中断'); fs.writeSync(o, buf, 0, k); p += k; } }
    finally { fs.closeSync(i); }
  } finally { fs.closeSync(o); }
}
