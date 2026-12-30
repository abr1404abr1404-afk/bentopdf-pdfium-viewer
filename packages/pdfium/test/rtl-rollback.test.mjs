import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { TestEngine, paragraphText, runsFrom } from './helpers/engine.mjs';
import { lamAlefCases } from './rtl/fixtures/lam-alef-pdfs.mjs';
import { compareRgba, renderPdfPage } from './rtl/helpers/visual-snapshot.mjs';

const deletionCases = [
  ['lam-alef-word-start-ligature', 'first'],
  ['lam-alef-medial-ligature', 'first'],
  ['lam-alef-word-end-ligature', 'last'],
  ['lam-alef-with-neighboring-letters', 'first'],
  ['lam-alef-in-mixed-rtl-ltr-run', 'first'],
].map(([id, edge]) => {
  const fixture = lamAlefCases().find((entry) => entry.id === id);
  assert.ok(fixture, `rollback fixture ${id} must exist`);
  return { fixture, edge };
});

let engine;

before(async () => {
  engine = await TestEngine.create();
});

after(() => {
  engine?.setFailpoint(null);
  engine?.close();
});

function beginBaselineWithRedo(fixture, edge) {
  engine.open(fixture.pdf);
  engine.loadPage(0);
  const originalModel = engine.buildModel();
  const originalText = paragraphText(originalModel[0]);
  const editedText = edge === 'first' ? originalText.slice(1) : originalText.slice(0, -1);
  const edit = engine.commitParagraph(
    originalModel[0].id,
    runsFrom(originalModel[0], editedText),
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
  assert.equal(engine.redo(), 1, `${label}: preserved redo command is not executable`);
  assert.notEqual(paragraphText(engine.buildModel()[0]), baseline.text, `${label}: redo had no effect`);
  assert.equal(engine.undo(), 1, `${label}: preserved redo command could not be undone again`);
  assert.equal(paragraphText(engine.buildModel()[0]), baseline.text, `${label}: undo did not restore text`);
  assert.equal(engine.historyDepth(0), baseline.undo, `${label}: undo depth changed after redo/undo`);
  assert.equal(engine.historyDepth(1), baseline.redo, `${label}: redo depth changed after redo/undo`);
}

for (const { fixture, edge } of deletionCases) {
  for (const failpoint of [
    'after-matrix',
    'after-charcodes',
    'after-positions',
    'after-surgical-before-model',
    'before-history-commit',
  ]) {
    test(`rolls back ${fixture.id} at ${failpoint}`, () => {
      const baseline = beginBaselineWithRedo(fixture, edge);
      assert.equal(engine.saveForSession().saved, true, `${fixture.id}/${failpoint}: clean document must save`);
      assert.equal(engine.saveDirect().saved, true, `${fixture.id}/${failpoint}: clean legacy save must work`);
      const para = engine.buildModel()[0];
      const editedText = edge === 'first' ? baseline.text.slice(1) : baseline.text.slice(0, -1);
      engine.setFailpoint(failpoint);
      const result = engine.commitParagraph(
        para.id,
        runsFrom(para, editedText),
        para.format,
      );
      assert.equal(result?.commitApplied, false, `${fixture.id}/${failpoint}: injected edit must be rejected`);
      assertRolledBack(baseline, `${fixture.id}/${failpoint}`);
    });
  }
}

test('fails closed when an inverse operation cannot be applied', () => {
  const { fixture, edge } = deletionCases[1];
  const baseline = beginBaselineWithRedo(fixture, edge);
  const para = engine.buildModel()[0];
  const editedText = edge === 'first' ? baseline.text.slice(1) : baseline.text.slice(0, -1);
  engine.setFailpoint('after-charcodes,rollback-inverse');
  const failed = engine.commitParagraph(
    para.id,
    runsFrom(para, editedText),
    para.format,
  );
  assert.equal(failed, null, 'incomplete rollback must not look like an ordinary rejection');
  assert.equal(engine.historyDepth(0), baseline.undo);
  assert.equal(engine.historyDepth(1), baseline.redo);
  assert.equal(engine.pageObjectCount(), baseline.objects);
  const incompleteRaster = renderPdfPage(engine, 612, 792);
  assert.ok(
    compareRgba(incompleteRaster, baseline.raster, { channelTolerance: 0 }).differingPixels > 0,
    'mutation probe must leave a detectable page change when its inverse is skipped',
  );
  assert.deepEqual(
    engine.saveForSession(),
    { saved: false, size: 0 },
    'session-aware save must block export after incomplete rollback',
  );
  assert.deepEqual(
    engine.saveDirect(),
    { saved: false, size: 0 },
    'legacy document save must also block export after incomplete rollback',
  );

  const blocked = engine.commitParagraph(
    para.id,
    runsFrom(para, editedText),
    para.format,
  );
  assert.equal(blocked?.commitApplied, false);
  assert.equal(blocked?.surgicalReason, 'page blocked after incomplete rollback');
  assert.equal(engine.historyDepth(0), baseline.undo);
  assert.equal(engine.historyDepth(1), baseline.redo);
});
