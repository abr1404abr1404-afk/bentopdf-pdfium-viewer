import { readFileSync } from 'node:fs';
import { buildPdf } from '../../helpers/pdf-builder.mjs';

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const FONT_SIZE = 24;
const BASELINE_Y = 700;
const embeddedFont = readFileSync(new URL('../assets/NotoNaskhArabic-Regular.ttf', import.meta.url));

function utf16Hex(text) {
  let hex = '';
  for (const scalar of text) {
    const cp = scalar.codePointAt(0);
    if (cp <= 0xffff) {
      hex += cp.toString(16).padStart(4, '0');
    } else {
      const value = cp - 0x10000;
      hex += (0xd800 + (value >> 10)).toString(16).padStart(4, '0');
      hex += (0xdc00 + (value & 0x3ff)).toString(16).padStart(4, '0');
    }
  }
  return hex.toUpperCase();
}

function codeHex(code) {
  if (!Number.isInteger(code) || code < 1 || code > 0xffff) {
    throw new RangeError(`Synthetic glyph code must be an integer in [1, 65535], got ${code}`);
  }
  return code.toString(16).padStart(4, '0').toUpperCase();
}

function makeCase({ id, description, glyphs, expectedText, visual = true, chunks = [{ indices: glyphs.map((_, i) => i), x: 100 }] }) {
  if (typeof expectedText !== 'string') {
    throw new TypeError(`${id}: expectedText must state the expected PDFium model text explicitly`);
  }

  const codes = new Set();
  const usedGlyphs = new Set();
  for (const { code, gid, width } of glyphs) {
    if (!Number.isInteger(gid) || gid < 0 || gid > 0xffff) {
      throw new RangeError(`${id}: glyph gid must be an integer in [0, 65535]`);
    }
    if (!Number.isInteger(width) || width <= 0 || width > 2000) {
      throw new RangeError(`${id}: glyph width must be a positive font-unit integer`);
    }
    if (codes.has(code)) throw new Error(`${id}: duplicate CID ${code}`);
    codes.add(code);
  }
  for (const chunk of chunks) {
    if (!Number.isFinite(chunk.x)) throw new TypeError(`${id}: every text chunk needs a finite x coordinate`);
    for (const index of chunk.indices) {
      if (!Number.isInteger(index) || index < 0 || index >= glyphs.length) {
        throw new RangeError(`${id}: chunk references unknown glyph index ${index}`);
      }
      if (usedGlyphs.has(index)) throw new Error(`${id}: glyph index ${index} occurs in more than one chunk`);
      usedGlyphs.add(index);
    }
  }
  if (usedGlyphs.size !== glyphs.length) throw new Error(`${id}: every glyph must occur in a text chunk`);

  const cmapEntries = glyphs
    .map(({ code, text }) => `<${codeHex(code)}> <${utf16Hex(text)}>`)
    .join('\n');
  const cmap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Synthetic-LamAlef-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    `${glyphs.length} beginbfchar`,
    cmapEntries,
    'endbfchar',
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
  const cmapBytes = new TextEncoder().encode(cmap);

  const maxCode = Math.max(...glyphs.map(({ code }) => code));
  const cidToGid = new Uint8Array((maxCode + 1) * 2);
  for (const { code, gid } of glyphs) {
    cidToGid[code * 2] = (gid >> 8) & 0xff;
    cidToGid[code * 2 + 1] = gid & 0xff;
  }
  const widths = glyphs.map(({ width }) => width).join(' ');
  const content = chunks
    .map(({ indices, x }) => {
      const textCodes = indices.map((index) => codeHex(glyphs[index].code)).join('');
      return `BT /F0 ${FONT_SIZE} Tf 1 0 0 1 ${x} ${BASELINE_Y} Tm <${textCodes}> Tj ET\n`;
    })
    .join('');
  const contentBytes = new TextEncoder().encode(content);

  const pdf = buildPdf([
    { body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    {
      body:
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        '/Resources << /Font << /F0 5 0 R >> >> /Contents 4 0 R >>',
    },
    { body: `<< /Length ${contentBytes.length} >>`, stream: contentBytes },
    {
      body:
        '<< /Type /Font /Subtype /Type0 /BaseFont /SyntheticLamAlef ' +
        '/Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    },
    {
      body:
        '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SyntheticLamAlef ' +
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ' +
        `/FontDescriptor 8 0 R /CIDToGIDMap 10 0 R /DW 1000 /W [1 [${widths}]] >>`,
    },
    { body: `<< /Length ${cmapBytes.length} >>`, stream: cmapBytes },
    {
      body:
        '<< /Type /FontDescriptor /FontName /SyntheticLamAlef /Flags 32 ' +
        '/FontBBox [-500 -300 1500 1000] /ItalicAngle 0 /Ascent 1000 ' +
        `/Descent -400 /CapHeight 700 /StemV 80 /FontFile2 9 0 R >>`,
    },
    { body: `<< /Length ${embeddedFont.length} /Length1 ${embeddedFont.length} >>`, stream: embeddedFont },
    { body: `<< /Length ${cidToGid.length} >>`, stream: cidToGid },
  ]);

  return Object.freeze({
    id,
    description,
    pdf,
    // Stream order and RTL model reading order are intentionally separate.
    sourceText: glyphs.map(({ text }) => text).join(''),
    expectedText,
    visual,
    glyphs: glyphs.map(({ code, text, gid, width }) => Object.freeze({ code, text, gid, width })),
    chunks: chunks.map(({ indices, x }) => Object.freeze({ indices: Object.freeze([...indices]), x })),
  });
}

const cases = [
  makeCase({
    id: 'lam-alef-word-start-ligature',
    description: 'Isolated lam-alef presentation glyph with a neighboring Arabic letter.',
    expectedText: '\u0633\u0644\u0627',
    glyphs: [
      { code: 1, text: '\u0644\u0627', gid: 734, width: 518 },
      { code: 2, text: '\u0633', gid: 247, width: 1013 },
    ],
  }),
  makeCase({
    id: 'lam-alef-medial-ligature',
    description: 'A final lam-alef ligature between neighboring Arabic glyphs.',
    expectedText: '\u0645\u0644\u0627\u0645',
    glyphs: [
      { code: 1, text: '\u0645', gid: 482, width: 489 },
      { code: 2, text: '\u0644\u0627', gid: 735, width: 610 },
      { code: 3, text: '\u0645', gid: 482, width: 489 },
    ],
  }),
  makeCase({
    id: 'lam-alef-word-end-ligature',
    description: 'Lam-alef ligature with a connected seen form beside it.',
    expectedText: '\u0644\u0627\u0633',
    glyphs: [
      { code: 1, text: '\u0633', gid: 250, width: 658 },
      { code: 2, text: '\u0644\u0627', gid: 735, width: 610 },
    ],
  }),
  makeCase({
    id: 'lam-alef-with-neighboring-letters',
    description: 'Separate lam and alef glyphs with Arabic neighbors.',
    expectedText: '\u0645\u0627\u0644\u0645',
    glyphs: [
      { code: 1, text: '\u0645', gid: 482, width: 489 },
      { code: 2, text: '\u0644', gid: 446, width: 591 },
      { code: 3, text: '\u0627', gid: 4, width: 253 },
      { code: 4, text: '\u0645', gid: 482, width: 489 },
    ],
  }),
  makeCase({
    id: 'lam-alef-in-mixed-rtl-ltr-run',
    description: 'Arabic ligature with an Arabic numeral in the embedded-font glyph set.',
    expectedText: '2\u0644\u0627A',
    visual: false,
    glyphs: [
      { code: 1, text: 'A', gid: 0, width: 600 },
      { code: 2, text: '\u0644\u0627', gid: 734, width: 518 },
      { code: 3, text: '2', gid: 1230, width: 572 },
    ],
  }),
  makeCase({
    id: 'lam-alef-across-text-object-boundary',
    description: 'Connected Arabic glyphs placed in adjacent PDF text objects.',
    expectedText: '\u0645\u0644\u0627\u0645',
    glyphs: [
      { code: 1, text: '\u0645', gid: 482, width: 489 },
      { code: 2, text: '\u0644\u0627', gid: 735, width: 610 },
      { code: 3, text: '\u0645', gid: 482, width: 489 },
    ],
    chunks: [
      { indices: [0], x: 100 },
      { indices: [1], x: 111.736 },
      { indices: [2], x: 126.376 },
    ],
  }),
];

const casesById = new Map(cases.map((testCase) => [testCase.id, testCase]));

/** Return metadata and PDF bytes for every synthetic lam-alef case. */
export function lamAlefCases() {
  return cases;
}

/** Return one synthetic PDF byte array by case id. */
export function lamAlefPdf(id) {
  const testCase = casesById.get(id);
  if (!testCase) {
    throw new Error(`Unknown lam-alef fixture "${id}". Known cases: ${[...casesById.keys()].join(', ')}`);
  }
  return testCase.pdf;
}
