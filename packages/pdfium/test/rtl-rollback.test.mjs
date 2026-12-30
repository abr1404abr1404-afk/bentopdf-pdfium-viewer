import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { TestEngine, paragraphText, runsFrom } from './helpers/engine.mjs';
import { lamAlefCases } from './rtl/fixtures/lam-alef-pdfs.mjs';
import { compareRgba, renderPdfPage } from './rtl/helpers/visual-snapshot.mjs';

const fixture = lamAlefCases().find((entry) => entry.id === 'lam-alef-medial-ligature');
assert.ok(fixture, 'rollback fixture must exist');

let engine;

before(async () => {
  engine = await TestEngine.create();
});

after(() => {
  engine?.setFailpoint(null);
  engine?.close();
});

function beginBaselineWithRedo() {
  engine.open(fixture.pdf);
  engine.loadPage(0);
  const originalModel = engine.buildModel();
  const originalText = paragraphText(originalModel[0]);
  const edit = engine.commitParagraph(
    originalModel[0].id,
    runsFrom(originalModel[0], originalText.slice(1)),
    originalModel[0].format,
  );
  assert.equal(edit?.commitApplied, true, 'fixture must accept the supported edge deletion');
  assert.equal(engine.undo(), 1, 'seed an existing redo command');
  assert.equal(paragraphText(engine.buildModel()[0]), originalText);
  assert.equal(engine.historyDepth(0), 0);
  assert.equal(engine.historyDepth(1), 1);
  return {
    model: engine.buildModel(),
    text: originalText,
    objects: engine.pageObjectCount(),
    raster: renderPdfPage(engine, 612, 792),
    undo: engine.historyDepth(0),
    redo: engine.historyDepth(1),
  };
}

function assertRolledBack(baseline, label) {
  assert.equal(paragraphText(engine.buildModel()[0]), baseline.text, `${label}: text differs`);
  const semanticModel = (model) => model.map(({ id, ...paragraph }) => paragraph);
  assert.deepEqual(
    semanticModel(engine.buildModel()),
    semanticModel(baseline.model),
    `${label}: semantic model fingerprint differs`,
  );
  assert.equal(engine.pageObjectCount(), baseline.objects, `${label}: page object count differs`);
  const raster = renderPdfPage(engine, 612, 792);
  const diff = compareRgba(raster, baseline.raster, { channelTolerance: 0 });
  assert.equal(diff.differingPixels, 0, `${label}: ${diff.differingPixels} raster pixels differ`);
  assert.equal(engine.historyDepth(0), baseline.undo, `${label}: undo stack changed`);
  assert.equal(engine.historyDepth(1), baseline.redo, `${label}: redo stack changed`);
}

for (const failpoint of [
  'after-matrix',
  'after-charcodes',
  'after-positions',
  'after-surgical-before-model',
  'before-history-commit',
]) {
  test(`rolls back RTL mutation at ${failpoint}`, () => {
    const baseline = beginBaselineWithRedo();
    const para = engine.buildModel()[0];
    engine.setFailpoint(failpoint);
    const result = engine.commitParagraph(
      para.id,
      runsFrom(para, baseline.text.slice(1)),
      para.format,
    );
    assert.equal(result?.commitApplied, false, `${failpoint}: the injected edit must be rejected`);
    assertRolledBack(baseline, failpoint);
  });
}

test('fails closed when an inverse operation cannot be applied', () => {
  const baseline = beginBaselineWithRedo();
  const para = engine.buildModel()[0];
  engine.setFailpoint('after-charcodes,rollback-inverse');
  const failed = engine.commitParagraph(
    para.id,
    runsFrom(para, baseline.text.slice(1)),
    para.format,
  );
  assert.equal(failed, null, 'incomplete rollback must not look like an ordinary rejection');
  assert.equal(engine.historyDepth(0), baseline.undo);
  assert.equal(engine.historyDepth(1), baseline.redo);
  assert.equal(engine.pageObjectCount(), baseline.objects);

  const blocked = engine.commitParagraph(
    para.id,
    runsFrom(para, baseline.text.slice(1)),
    para.format,
  );
  assert.equal(blocked?.commitApplied, false);
  assert.equal(blocked?.surgicalReason, 'page blocked after incomplete rollback');
  assert.equal(engine.historyDepth(0), baseline.undo);
  assert.equal(engine.historyDepth(1), baseline.redo);
});
