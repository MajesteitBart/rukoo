'use strict';

const zlib = require('zlib');
const iconv = require('iconv-lite');

const literal = (text) => `(${iconv.encode(text, 'win1252').toString('latin1').replace(/[\\()]/g, (c) => `\\${c}`)})`;

function makePdf(pages, { compress = true, type0 = false, objectStream = false, cmap: ownCmap = null } = {}) {
  const chars = [...new Set(pages.flat().join(''))];
  const cid = (ch) => (chars.indexOf(ch) + 1).toString(16).padStart(4, '0');
  const show = (line) => (type0 ? `<${[...line].map(cid).join('')}> Tj` : `${literal(line)} Tj`);
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const stream = (dict, data) => {
    const bytes = compress ? zlib.deflateSync(Buffer.from(data, 'latin1')) : Buffer.from(data, 'latin1');
    return { dict: `${dict}${compress ? '/Filter/FlateDecode' : ''}/Length ${bytes.length}`, bytes };
  };

  const catalog = add('<</Type/Catalog/Pages 2 0 R>>');
  const tree = add(null);
  let font;
  if (type0) {
    const map = chars.map((ch) => `<${cid(ch)}> <${Buffer.from(ch, 'utf16le').swap16().toString('hex')}>`).join('\n');
    const cmap = ownCmap || `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n${chars.length} beginbfchar\n${map}\nendbfchar\nendcmap end end`;
    const toUnicode = add(stream('<<', cmap));
    const cidFont = add(`<</Type/Font/Subtype/CIDFontType2/BaseFont/Fixture/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 600>>`);
    font = add(`<</Type/Font/Subtype/Type0/BaseFont/Fixture/Encoding/Identity-H/DescendantFonts[${cidFont} 0 R]/ToUnicode ${toUnicode} 0 R>>`);
  } else {
    font = add('<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>');
  }
  const kids = [];
  for (const lines of pages) {
    const content = `BT /F1 12 Tf 72 760 Td 16 TL ${lines.map((l, i) => (i ? `T* ${show(l)}` : show(l))).join(' ')} ET`;
    const contents = add(stream('<<', content));
    kids.push(add(`<</Type/Page/Parent ${tree} 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 ${font} 0 R>>>>/Contents ${contents} 0 R>>`));
  }
  objects[tree - 1] = `<</Type/Pages/Kids[${kids.map((k) => `${k} 0 R`).join(' ')}]/Count ${kids.length}>>`;

  const packed = objectStream ? [tree, font] : [];
  if (packed.length) {
    let head = '';
    let body = '';
    for (const num of packed) {
      head += `${num} ${body.length} `;
      body += `${objects[num - 1]}\n`;
    }
    add(stream(`<</Type/ObjStm/N ${packed.length}/First ${head.length}`, head + body));
  }

  const parts = [Buffer.from('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let size = parts[0].length;
  objects.forEach((body, i) => {
    const num = i + 1;
    if (packed.includes(num)) return;
    offsets[num] = size;
    const chunk =
      typeof body === 'string'
        ? Buffer.from(`${num} 0 obj\n${body}\nendobj\n`, 'latin1')
        : Buffer.concat([Buffer.from(`${num} 0 obj\n${body.dict}>>\nstream\n`, 'latin1'), body.bytes, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    parts.push(chunk);
    size += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let n = 1; n <= objects.length; n++) xref.push(offsets[n] ? `${String(offsets[n]).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n');
  parts.push(Buffer.from(`${xref.join('')}trailer\n<</Size ${objects.length + 1}/Root ${catalog} 0 R>>\nstartxref\n${size}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

module.exports = { makePdf };
