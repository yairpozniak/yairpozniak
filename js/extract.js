// Pulls the text and the links out of a Word (.docx) or PDF file, inside the phone.
// Returns { text, links: [{ url, label }] } or null when the file can't be read.

export async function extractFile(blob, name = '', mime = '') {
  const n = name.toLowerCase();
  try {
    if (mime.includes('wordprocessingml') || n.endsWith('.docx')) return await readDocx(blob);
    if (mime === 'application/pdf' || n.endsWith('.pdf')) return await readPdf(blob);
  } catch (err) {
    console.warn('extract failed', err);
  }
  return null;
}

// ---------- Word ----------
// A .docx is a zip. Read the zip's directory, inflate only the files we need.
async function unzip(buf, wanted) {
  const v = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = {};
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const fname = dec.decode(new Uint8Array(buf, p + 46, nl));
    p += 46 + nl + xl + cl;
    if (!wanted.includes(fname)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = new Uint8Array(buf, start, size);
    if (method === 0) out[fname] = dec.decode(data);
    else if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      out[fname] = await new Response(stream).text();
    }
  }
  return out;
}

const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');

async function readDocx(blob) {
  const files = await unzip(await blob.arrayBuffer(), ['word/document.xml', 'word/_rels/document.xml.rels', 'word/numbering.xml']);
  const xml = files['word/document.xml'];
  if (!xml) return null;
  // Link targets
  const rels = {};
  for (const m of (files['word/_rels/document.xml.rels'] || '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = m[0].match(/Id="([^"]+)"/)?.[1], t = m[0].match(/Target="([^"]+)"/)?.[1];
    if (id && t && /^https?:/i.test(t)) rels[id] = unxml(t);
  }
  // Which lists are numbered (1. 2. 3.) and which are bullets
  const numXml = files['word/numbering.xml'] || '';
  const absFmt = {};
  for (const a of numXml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[\s\S]*?<\/w:abstractNum>/g)) {
    absFmt[a[1]] = a[0].match(/<w:lvl w:ilvl="0"[\s\S]*?<w:numFmt w:val="(\w+)"/)?.[1] || 'bullet';
  }
  const numFmt = {};
  for (const m of numXml.matchAll(/<w:num w:numId="(\d+)"[^>]*>\s*<w:abstractNumId w:val="(\d+)"/g)) numFmt[m[1]] = absFmt[m[2]];
  const counters = {};

  const lines = [], links = [];
  for (const pm of xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const p = pm[1] || '';
    const num = p.match(/<w:numPr>[\s\S]*?<w:ilvl w:val="(\d)"\/>[\s\S]*?<w:numId w:val="(\d+)"\/>/) || p.match(/<w:numPr>[\s\S]*?<w:numId w:val="(\d+)"\/>/);
    let prefix = '';
    if (num) {
      const ilvl = num.length === 3 ? +num[1] : 0, id = num.length === 3 ? num[2] : num[1];
      const fmt = numFmt[id];
      if (id !== '0') {
        if (ilvl === 0 && fmt === 'decimal') { counters[id] = (counters[id] || 0) + 1; prefix = `${counters[id]}. `; }
        else prefix = '• ';
      }
    }
    let text = '', linkId = null, linkText = '', instr = '';
    for (const t of p.matchAll(/<w:hyperlink\b[^>]*>|<\/w:hyperlink>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:br\b[^>]*\/>|<w:cr\/>|<w:tab\/>|<w:instrText[^>]*>([^<]*)<\/w:instrText>/g)) {
      const tok = t[0];
      if (tok.startsWith('<w:hyperlink')) { linkId = tok.match(/r:id="([^"]+)"/)?.[1] || null; linkText = ''; }
      else if (tok === '</w:hyperlink>') {
        if (linkId && rels[linkId]) links.push({ url: rels[linkId], label: linkText.trim() });
        linkId = null;
      } else if (tok.startsWith('<w:br') || tok === '<w:cr/>') { text += '\n'; if (linkId) linkText += ' '; }
      else if (tok === '<w:tab/>') text += ' ';
      else if (t[2] != null) instr += unxml(t[2]);
      else { const s = unxml(t[1] || ''); text += s; if (linkId) linkText += s; }
    }
    const fld = instr.match(/HYPERLINK\s+"([^"]+)"/);
    if (fld && /^https?:/i.test(fld[1])) links.push({ url: fld[1], label: text.trim() });
    lines.push(prefix + text);
  }
  return { text: lines.join('\n'), links };
}

// ---------- PDF ----------
let pdfjs = null;
async function loadPdf() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

export async function readPdf(blob, lib) {
  const P = lib || await loadPdf();
  const data = new Uint8Array(await blob.arrayBuffer());
  const doc = await P.getDocument({ data, isEvalSupported: false }).promise;
  const out = [], links = [];
  for (let i = 1; i <= Math.min(doc.numPages, 15); i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    // Rebuild lines: items come in reading order; a new line starts at a line break or a jump in height.
    const lines = [];
    let cur = null, prev = null;
    for (const it of tc.items) {
      if (it.str === undefined) continue;
      const x = it.transform[4], y = it.transform[5], w = it.width || 0;
      if (!cur || (prev && Math.abs(y - prev.y) > 3 && it.str.trim())) {
        if (!it.str.trim() && !it.hasEOL) continue;
        cur = { text: '', min: Infinity, max: -Infinity };
        lines.push(cur); prev = null;
      }
      if (it.str) {
        if (prev && cur.text && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) {
          const gap = Math.min(Math.abs(prev.x - (x + w)), Math.abs(x - (prev.x + prev.w)));
          if (gap > 1.5) cur.text += ' ';
        }
        cur.text += it.str;
        if (it.str.trim()) { cur.min = Math.min(cur.min, x); cur.max = Math.max(cur.max, x + w); prev = { x, y, w }; }
      }
      if (it.hasEOL) cur = null;
    }
    // Join lines that only wrapped because they hit the margin.
    const full = Math.max(...lines.map(l => (isFinite(l.min) ? l.max - l.min : 0)), 1);
    let last = null;
    for (const l of lines) {
      const t = l.text.replace(/\s+/g, ' ').trim();
      if (!t) { out.push(''); last = null; continue; }
      if (/^\d{1,2}$/.test(t)) continue; // a stacked fraction (1 over 4) breaks the line; skip it
      const wrapped = last && last.width > full * 0.78 && !/[.:!?]$/.test(last.text) && !/^(?:[•*\-▪●]|\d{1,2}[.)]\s|\.\d)/.test(t) && !/^https?:/.test(t);
      if (wrapped) { last.text += ' ' + t; out[out.length - 1] = last.text; last.width = l.max - l.min; continue; }
      last = { text: t, width: isFinite(l.min) ? l.max - l.min : 0 };
      out.push(t);
    }
    for (const a of await page.getAnnotations()) if (a.url && /^https?:/i.test(a.url)) links.push({ url: a.url, label: '' });
    out.push('');
  }
  let text = out.join('\n');
  // A long address can be broken over two lines; the link itself has it whole.
  for (const { url } of links) {
    if (text.includes(url)) continue;
    for (let k = url.length - 4; k >= 20; k--) {
      const head = url.slice(0, k), at = text.indexOf(head);
      if (at < 0) continue;
      const tail = url.slice(k);
      const after = text.slice(at + k).replace(/^\s+/, '');
      if (after.startsWith(tail)) {
        const skip = text.slice(at + k).length - after.length + tail.length;
        text = text.slice(0, at) + url + '\n' + text.slice(at + k + skip).replace(/^\s+/, '');
      }
      break;
    }
  }
  return { text, links: links.map(l => ({ ...l })) };
}
