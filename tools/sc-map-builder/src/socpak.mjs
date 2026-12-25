/** Minimal readers for .socpak (zip) and CryXmlB. Read-only, no dependencies. */
import fs from 'node:fs';
import zlib from 'node:zlib';

/** Changes with every game patch, so files cached from an older Data.p4k are not used again. */
export function p4kStamp(p4k) {
  const { size, mtimeMs } = fs.statSync(p4k);
  return `${size.toString(36)}-${Math.trunc(mtimeMs).toString(36)}`;
}

export const escapeRegex = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex body matching an archive path with either separator; the caller adds the anchors. */
export const p4kPathPattern = (p) => p.split('/').map(escapeRegex).join('[\\\\/]');

/** Returns [{ name, data() }] for a zip buffer (stored or deflate). Names use '/'. */
export function readZip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    out.push({
      name,
      data() {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + size);
        if (method === 0) return raw;
        if (method === 8) return zlib.inflateRawSync(raw);
        throw new Error(`unsupported zip method ${method} for ${name}`);
      },
    });
  }
  return out;
}

export const openSocpak = (file) => readZip(fs.readFileSync(file));

/** Parses a CryXmlB blob starting at `base` into { tag, attrs, children }. */
export function parseCryXml(buf, base = 0) {
  const u32 = (o) => buf.readUInt32LE(base + o);
  const nodeOff = u32(12);
  const nodeCount = u32(16);
  const attrOff = u32(20);
  const strOff = u32(36);
  const str = (o) => {
    const s = base + strOff + o;
    return buf.toString('utf8', s, buf.indexOf(0, s));
  };
  const nodes = [];
  for (let i = 0; i < nodeCount; i++) {
    const n = nodeOff + i * 28;
    const node = { tag: str(u32(n)), attrs: {}, children: [] };
    const na = buf.readUInt16LE(base + n + 8);
    const parent = buf.readInt32LE(base + n + 12);
    const firstAttr = u32(n + 16);
    for (let a = 0; a < na; a++) {
      const o = attrOff + (firstAttr + a) * 8;
      node.attrs[str(u32(o))] = str(u32(o + 4));
    }
    nodes.push(node);
    if (parent >= 0) nodes[parent].children.push(node);
  }
  return nodes[0];
}

/** Every CryXmlB blob embedded in a buffer (a .soc chunk file holds several). */
export function findCryXml(buf) {
  const out = [];
  for (let i = buf.indexOf('CryXmlB\0'); i >= 0; i = buf.indexOf('CryXmlB\0', i + 8)) out.push(parseCryXml(buf, i));
  return out;
}

export function* walk(node) {
  yield node;
  for (const c of node.children) yield* walk(c);
}
