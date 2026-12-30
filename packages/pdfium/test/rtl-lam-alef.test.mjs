import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { TestEngine, paragraphText, runsFrom } from './helpers/engine.mjs';
import { lamAlefCases } from './rtl/fixtures/lam-alef-pdfs.mjs';
import {
  compareRgba,
  countInkPixels,
  readPng,
  renderPdfPage,
  writePng,
} from './rtl/helpers/visual-snapshot.mjs';

const visualCases = lamAlefCases().filter((fixture) => fixture.visual);
const snapshotDirectory = new URL('./rtl/snapshots/', import.meta.url);

function crop(image, left, top, width, height) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((top + y) * image.width + left) * 4;
    image.pixels.copy(pixels, y * width * 4, from, from + width * 4);
  }
  return { width, height, pixels };
}

let engine;

before(async () => {
  engine = await TestEngine.create();
});

after(() => {
  engine?.close();
});

describe('synthetic lam-alef PDFs', () => {
  for (const fixture of lamAlefCases()) {
    test(`extracts expected text from ${fixture.id}`, () => {
      assert.ok(fixture.pdf instanceof Uint8Array);
      assert.ok(fixture.pdf.length > 0);
      assert.notEqual(fixture.sourceText, '\uFFFC');
      assert.notEqual(fixture.expectedText, '\uFFFC');

      engine.open(fixture.pdf);
      engine.loadPage(0);
      const paragraphs = engine.buildModel();
      const actualText = paragraphs.map(paragraphText).join('');

      assert.equal(actualText.includes('\uFFFC'), false);
      assert.equal(actualText, fixture.expectedText);
    });
  }
});

describe('RTL visual regression', () => {
  for (const fixture of visualCases) {
    test(`matches rendered appearance for ${fixture.id}`, async () => {
      engine.open(fixture.pdf);
      engine.loadPage(0);
      const page = renderPdfPage(engine, 612, 792);
      const actual = crop(page, 70, 35, 300, 130);
      assert.ok(countInkPixels(actual) > 80, `${fixture.id}: raster appears blank`);

      const snapshotUrl = new URL(`${fixture.id}.png`, snapshotDirectory);
      if (process.env.UPDATE_RTL_VISUAL === '1') {
        await mkdir(fileURLToPath(snapshotDirectory), { recursive: true });
        await writePng(fileURLToPath(snapshotUrl), actual);
        return;
      }

      let expected;
      try {
        expected = await readPng(fileURLToPath(snapshotUrl));
      } catch (error) {
        assert.fail(`Missing visual baseline ${snapshotUrl.pathname}; regenerate with UPDATE_RTL_VISUAL=1: ${error.message}`);
      }
      const diff = compareRgba(actual, expected, { channelTolerance: 8 });
      const maxChangedPixels = Math.max(8, Math.floor(actual.width * actual.height * 0.0002));
      assert.ok(
        diff.equal || diff.differingPixels <= maxChangedPixels,
        `${fixture.id}: ${diff.differingPixels}/${diff.totalPixels} pixels changed ` +
          `(allowed ${maxChangedPixels}; max channel delta ${diff.maxChannelDelta})`,
      );

      const originalParagraph = engine.buildModel()[0];
      const originalText = paragraphText(originalParagraph);
      const undoDepthBefore = engine.historyDepth(0);
      const redoDepthBefore = engine.historyDepth(1);
      const insertionAt = Math.max(1, Math.min(originalText.length - 1, Math.floor(originalText.length / 2)));
      const rejected = engine.commitParagraph(
        originalParagraph.id,
        runsFrom(
          originalParagraph,
          `${originalText.slice(0, insertionAt)}\u0628${originalText.slice(insertionAt)}`,
        ),
        originalParagraph.format,
      );
      assert.equal(rejected?.commitApplied, false, `${fixture.id}: RTL attempt should remain blocked`);
      assert.equal(rejected?.surgicalReason, 'rtl insert mid-word');
      assert.equal(paragraphText(engine.buildModel()[0]), originalText);
      assert.equal(engine.historyDepth(0), undoDepthBefore, `${fixture.id}: rejected edit changed undo history`);
      assert.equal(engine.historyDepth(1), redoDepthBefore, `${fixture.id}: rejected edit changed redo history`);

      const afterRejectedEdit = crop(renderPdfPage(engine, 612, 792), 70, 35, 300, 130);
      const unchanged = compareRgba(afterRejectedEdit, actual, { channelTolerance: 0 });
      assert.equal(
        unchanged.differingPixels,
        0,
        `${fixture.id}: rejected RTL edit changed ${unchanged.differingPixels} rendered pixels`,
      );
    });
  }
});
