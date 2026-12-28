import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TestEngine, paragraphText } from './helpers/engine.mjs';
import { lamAlefCases } from './rtl/fixtures/lam-alef-pdfs.mjs';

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
