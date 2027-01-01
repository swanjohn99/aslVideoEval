import assert from 'node:assert/strict';

export function classRow(page, id) {
  return page.locator(`[data-accordion-id="${id}"]`);
}

export function contentRow(page, id) {
  return page.locator(`[data-content-id="${id}"]`);
}

async function submitNewNode(page, name) {
  const editor = page.locator('dialog.classes-node-editor[open]');
  await editor.locator('[data-name]').fill(name);
  await editor.locator('[data-save]').click();
  await editor.waitFor({state: 'detached'});
  await page.getByText('All changes saved', {exact: true}).waitFor();
}

export async function addClassChild(page, parent, kind, name) {
  const menu = parent.getByTestId(`add-${kind}-menu`);
  assert.equal(await menu.count(), 1, `The selected parent must expose its add-${kind} control`);
  await menu.locator('summary').click();
  await menu.getByTestId(`create-${kind}`).click();
  await submitNewNode(page, name);
}

export async function createClassContent(page, {className, unitName, kind, itemName, publish = false}) {
  await page.goto('/classes');
  await page.locator('#add-class').click();
  await submitNewNode(page, className);

  const newClass = page.locator('.class-accordion-row[data-accordion-id]').filter({hasText: className}).first();
  const classId = await newClass.getAttribute('data-accordion-id');
  const course = classRow(page, classId);
  assert.equal(await course.locator('[data-title]').textContent(), className);
  await course.locator('[data-class-focus-key]').click();
  await addClassChild(page, course, 'unit', unitName);

  const newUnit = page.locator(`[id="class-panel-${classId}"] .unit-accordion-row[data-accordion-id]`);
  const unitId = await newUnit.getAttribute('data-accordion-id');
  const unit = classRow(page, unitId);
  assert.equal(await unit.locator('[data-title]').textContent(), unitName);
  await unit.locator('[data-class-focus-key]').click();
  await addClassChild(page, unit, kind, itemName);

  const newItem = page.locator(`[id="unit-panel-${unitId}"] [data-content-id]`);
  const itemId = await newItem.getAttribute('data-content-id');
  const item = contentRow(page, itemId);
  assert.equal(await item.locator('[data-title]').textContent(), itemName);
  if (publish) {
    await page.locator('[data-organizer-focus="all"]').click();
    for (const row of [course, unit, item]) {
      await row.locator('[data-publication-state="draft"]').click();
      await row.getByTestId('publish-node').click();
      await row.locator('[data-publication-state="published"]').waitFor();
      await page.getByText('All changes saved', {exact: true}).waitFor();
    }
  }
  return {classId, unitId, itemId};
}

export async function createPublishedAssignment(teacher) {
  const {classId, unitId, itemId} = await createClassContent(teacher.page, {
    className: 'Functional ASL',
    unitName: 'Introductions',
    kind: 'assignment',
    itemName: 'Signed introduction',
    publish: true
  });
  const persisted = await teacher.page.evaluate(async classId => {
    const {decodeClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/teacher/classes/' + classId);
    if (!response.ok) throw Error('Teacher class read failed: ' + response.status);
    return decodeClass(new Uint8Array(await response.arrayBuffer()));
  }, classId);
  const unit = persisted.units.find(entry => entry.id === unitId);
  const assignment = unit?.items.find(entry => entry.id === itemId);
  assert.equal(assignment?.title, 'Signed introduction');
  assert.deepEqual([persisted.publication_state, unit?.publication_state, assignment?.publication_state],
    ['published', 'published', 'published']);
  return {classId, unitId, assignmentId: itemId};
}

export function studioPath({classId, unitId, assignmentId}, view) {
  return '/studio?' + new URLSearchParams({view, tab: 'assignments', class: classId, unit: unitId, assignment: assignmentId});
}

export async function syntheticVideo(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 120;
    const stream = canvas.captureStream(10);
    const chunks = [];
    const recorder = new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8'});
    recorder.ondataavailable = event => {if (event.data.size) chunks.push(event.data);};
    const stopped = new Promise(resolve => {recorder.onstop = resolve;});
    recorder.start();
    const ctx = canvas.getContext('2d');
    for (let frame = 0; frame < 30; frame++) {
      ctx.fillStyle = frame % 2 ? '#0369a1' : '#fef3c7'; ctx.fillRect(0, 0, 160, 120);
      await new Promise(requestAnimationFrame);
    }
    recorder.stop(); await stopped; stream.getTracks().forEach(track => track.stop());
    const blob = new Blob(chunks, {type: 'video/webm'});
    if (!blob.size) throw Error('Synthetic video was empty');
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return {name: 'synthetic-introduction.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes)};
}
