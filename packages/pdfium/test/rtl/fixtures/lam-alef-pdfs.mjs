import { buildPdf } from '../../helpers/pdf-builder.mjs';

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const FONT_SIZE = 18;
const START_X = 100;
const BASELINE_Y = 700;

function utf16Hex(text) {
  let hex = '';
  for (const scalar of text) {
    const cp = scalar.codePointAt(0);
    if (cp <= 0xffff) {
      hex += cp.toString(16).padStart(4, '0');
      continue;
    }
    const value = cp - 0x10000;
    hex += (0xd800 + (value >> 10)).toString(16).padStart(4, '0');
    hex += (0xdc00 + (value & 0x3ff)).toString(16).padStart(4, '0');
  }
  return hex.toUpperCase();
}

function codeHex(code) {
  if (!Number.isInteger(code) || code < 1 || code > 0xffff) {
    throw new RangeError(`Synthetic glyph code must be an integer in [1, 65535], got ${code}`);
  }
  return code.toString(16).padStart(4, '0').toUpperCase();
}

function makeCase({ id, description, glyphs, expectedText, chunks = [glyphs.map((_, i) => i)] }) {
  if (typeof expectedText !== 'string') {
    throw new TypeError(`${id}: expectedText must state the expected PDFium model text explicitly`);
  }
  const ids = new Set();
  for (const chunk of chunks) {
    for (const index of chunk) {
      if (!Number.isInteger(index) || index < 0 || index >= glyphs.length) {
        throw new RangeError(`${id}: chunk references unknown glyph index ${index}`);
      }
      if (ids.has(index)) throw new Error(`${id}: glyph index ${index} occurs in more than one chunk`);
      ids.add(index);
    }
  }
  if (ids.size !== glyphs.length) throw new Error(`${id}: every glyph must occur in a text chunk`);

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

  // Each chunk is drawn in a separate text object. This lets tests model a
  // ligature and its neighbors in one object, or split them at object bounds.
  const content = chunks
    .map((chunk, chunkIndex) => {
      const codes = chunk.map((index) => codeHex(glyphs[index].code)).join('');
      const x = START_X + chunkIndex * 120;
      return `BT /F0 ${FONT_SIZE} Tf 1 0 0 1 ${x} ${BASELINE_Y} Tm <${codes}> Tj ET\n`;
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
        '/FontDescriptor 8 0 R /CIDToGIDMap /Identity /DW 600 >>',
    },
    { body: `<< /Length ${cmapBytes.length} >>`, stream: cmapBytes },
    {
      body:
        '<< /Type /FontDescriptor /FontName /SyntheticLamAlef /Flags 32 ' +
        '/FontBBox [-500 -300 1500 1000] /ItalicAngle 0 /Ascent 800 ' +
        '/Descent -200 /CapHeight 700 /StemV 80 >>',
    },
  ]);

  return Object.freeze({
    id,
    description,
    pdf,
    // Text in the content stream's glyph order is not necessarily the model's
    // logical reading order for RTL. Keep the two expectations explicit.
    sourceText: glyphs.map(({ text }) => text).join(''),
    expectedText,
    glyphs: glyphs.map(({ code, text }) => Object.freeze({ code, text })),
    chunks: chunks.map((chunk) => Object.freeze([...chunk])),
  });
}

const cases = [
  makeCase({
    id: 'lam-alef-word-start-ligature',
    description: 'Lam-alef represented by one synthetic glyph at a word start.',
    expectedText: '\u0633\u0644\u0627',
    glyphs: [
      { code: 1, text: '\u0644\u0627' },
      { code: 2, text: '\u0633' },
    ],
  }),
  makeCase({
    id: 'lam-alef-medial-ligature',
    description: 'Lam-alef ligature between neighboring Arabic letters.',
    expectedText: '\u0645\u0644\u0627\u0645',
    glyphs: [
      { code: 1, text: '\u0645' },
      { code: 2, text: '\u0644\u0627' },
      { code: 3, text: '\u0645' },
    ],
  }),
  makeCase({
    id: 'lam-alef-word-end-ligature',
    description: 'Lam-alef represented by one synthetic glyph at a word end.',
    expectedText: '\u0644\u0627\u0633',
    glyphs: [
      { code: 1, text: '\u0633' },
      { code: 2, text: '\u0644\u0627' },
    ],
  }),
  makeCase({
    id: 'lam-alef-with-neighboring-letters',
    description: 'Lam and alef represented as separate glyphs among neighbors.',
    expectedText: '\u0645\u0627\u0644\u0645',
    glyphs: [
      { code: 1, text: '\u0645' },
      { code: 2, text: '\u0644' },
      { code: 3, text: '\u0627' },
      { code: 4, text: '\u0645' },
    ],
  }),
  makeCase({
    id: 'lam-alef-in-mixed-rtl-ltr-run',
    description: 'Arabic lam-alef alongside Latin letters and digits in one text run.',
    expectedText: '2\u0644\u0627A',
    glyphs: [
      { code: 1, text: 'A' },
      { code: 2, text: '\u0644\u0627' },
      { code: 3, text: '2' },
    ],
  }),
  makeCase({
    id: 'lam-alef-across-text-object-boundary',
    description: 'Arabic neighbors and a lam-alef ligature in separate PDF text objects.',
    expectedText: '\u0645\u0644\u0627\u0645',
    glyphs: [
      { code: 1, text: '\u0645' },
      { code: 2, text: '\u0644\u0627' },
      { code: 3, text: '\u0645' },
    ],
    chunks: [[0], [1], [2]],
  }),
];

const casesById = new Map(cases.map((testCase) => [testCase.id, testCase]));

/** Return the immutable metadata for every synthetic lam-alef PDF case. */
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
