export async function createPublishedAssignment(teacher) {
  const page = teacher.page;
  await page.goto('/classes');
  await page.getByRole('button', {name: 'Create class', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('Functional ASL');
  await page.getByRole('dialog').getByRole('button', {name: 'Create class', exact: true}).click();
  await page.getByRole('button', {name: 'Expand to show units for Functional ASL'}).click();
  await page.getByText('+Unit ⌄', {exact: true}).click();
  await page.getByRole('button', {name: 'Create new unit', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('Introductions');
  await page.getByRole('dialog').getByRole('button', {name: 'Create unit', exact: true}).click();
  await page.getByRole('button', {name: 'Expand to show lessons and assignments for Introductions'}).click();
  await page.getByText('+Assignment ⌄', {exact: true}).click();
  await page.getByRole('button', {name: 'Create new assignment', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('Signed introduction');
  await page.getByRole('dialog').getByRole('button', {name: 'Create assignment', exact: true}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await page.getByText('All changes saved', {exact: true}).waitFor();
  await page.getByRole('button', {name: 'All', exact: true}).click();
  for (const title of ['Functional ASL', 'Introductions', 'Signed introduction']) {
    await page.getByLabel('Publication options for ' + title + ', currently draft', {exact: true}).click();
    await page.getByRole('button', {name: 'Publish', exact: true}).click();
    await page.getByLabel('Publication options for ' + title + ', currently published', {exact: true}).waitFor();
    await page.getByText('All changes saved', {exact: true}).waitFor();
  }
  const classId = await page.locator('.class-accordion-row').getAttribute('data-accordion-id');
  return page.evaluate(async classId => {
    const {decodeClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/teacher/classes/' + classId);
    if (!response.ok) throw Error('Teacher class read failed: ' + response.status);
    const course = await decodeClass(new Uint8Array(await response.arrayBuffer()));
    return {classId, unitId: course.units[0].id, assignmentId: course.units[0].items[0].id};
  }, classId);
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
