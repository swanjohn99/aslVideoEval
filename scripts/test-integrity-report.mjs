import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {api} from './github-api.mjs';

const exec = promisify(execFile);
const suites = ['acceptance', 'policies', 'tests', 'browser', 'comment-sync', 'media', 'offline', 'classroom', 'accessibility'];
const sha = /^[a-f0-9]{40}$/;
const positive = value => Number.isSafeInteger(value) && value > 0;
const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const validRepository = value => typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value);
export const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);

function logLines(log) {
  return log.split(/\r?\n/).map(line => line.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z /, ''));
}

// Accept only complete top-level JSON records emitted by the runner. No
// candidate-provided HTML, links or scripts are evaluated.
function records(lines, predicate) {
  const matches = [];
  let block = null;
  for (const line of lines) {
    if (line === '{') block = [];
    if (!block) continue;
    block.push(line);
    if (line !== '}') continue;
    try {
      const value = JSON.parse(block.join('\n'));
      if (predicate(value)) matches.push(value);
    } catch {
      // Unrelated or incomplete log output is not evidence.
    }
    block = null;
  }
  return matches.length === 1 ? matches[0] : null;
}

function jobRow(jobs, name, run, revision, repository) {
  const matches = jobs.filter(job => job.name === name);
  if (matches.length !== 1) return {name, conclusion: matches.length ? 'ambiguous' : 'missing', verified: false};
  const job = matches[0];
  const matchesRun = positive(job.id) && job.run_id === run.id && job.run_attempt === run.run_attempt &&
    job.head_sha === revision.head && job.status === 'completed';
  if (!matchesRun) return {name, conclusion: 'unverified job metadata', verified: false};
  return {name, id: job.id, conclusion: job.conclusion ?? 'unknown', verified: false,
    url: 'https://github.com/' + repository + '/actions/runs/' + run.id + '/job/' + job.id};
}

function readPreparation(lines, revision) {
  const record = records(lines, value => value && Object.hasOwn(value, 'overlaidPaths') &&
    Object.hasOwn(value, 'base') && Object.hasOwn(value, 'candidate'));
  return record?.base === revision.base && sha.test(record.candidate) && strings(record.overlaidPaths) ? record : null;
}

function readException(lines, revision) {
  const record = records(lines, value => value && Object.hasOwn(value, 'approvalComment') &&
    Object.hasOwn(value, 'replacedOriginalTestFiles'));
  if (record?.head !== revision.head || record?.base !== revision.base || !strings(record.replacedOriginalTestFiles)) return null;
  if (record.approvalComment === null && record.reason === null && !record.replacedOriginalTestFiles.length) return record;
  if (positive(record.approvalComment) && typeof record.reason === 'string' && record.replacedOriginalTestFiles.length) return record;
  return null;
}

function proofRows(lines, revision) {
  const record = records(lines, value => value && Object.hasOwn(value, 'declarations') &&
    Object.hasOwn(value, 'base') && Object.hasOwn(value, 'candidate'));
  if (record?.base !== revision.base || !sha.test(record.candidate) || !Array.isArray(record.declarations)) return null;
  const proofs = [];
  for (const item of record.declarations) {
    if (!item || !strings(item.paths) || typeof item.reason !== 'string' || typeof item.manifest !== 'string') return null;
    if (item.kind === 'behavior') {
      if (typeof item.test !== 'string' || typeof item.name !== 'string' || typeof item.message !== 'string') return null;
      const red = lines.indexOf('RED: expected assertion failed on base — ' + item.test);
      const green = lines.indexOf('GREEN: identical test passed on candidate — ' + item.test);
      proofs.push({...item, red: red !== -1, green: red !== -1 && green > red});
    } else {
      if (!['refactor', 'performance', 'not-reproducible'].includes(item.kind)) return null;
      proofs.push(item);
    }
  }
  return {candidate: record.candidate, proofs};
}

async function inspectJob(row, readLog, inspect) {
  if (!row.id) return row;
  try {
    const evidence = inspect(logLines(await readLog(row.id)));
    return evidence ? {...row, verified: true, ...evidence} : {...row, issue: 'Missing, ambiguous or revision-mismatched runner evidence'};
  } catch {
    return {...row, issue: 'Runner logs unavailable'};
  }
}

export async function inspectIntegrityRun({run, revision, jobs, readLog, repository}) {
  if (!positive(run?.id) || !positive(run.run_attempt) || run.event !== 'pull_request' ||
      run.status !== 'completed' || run.head_sha !== revision.head || !validRepository(repository) ||
      !Array.isArray(jobs)) {
    return {gate: {conclusion: 'unavailable'}, original: [], redGreen: {verified: false},
      issue: 'Upstream run or revision not verified'};
  }
  const row = name => jobRow(jobs, name, run, revision, repository);
  const original = await Promise.all(suites.map(suite => inspectJob(row('Original tests (' + suite + ')'), readLog, lines => {
    const preparation = readPreparation(lines, revision);
    const exception = readException(lines, revision);
    return preparation && exception ? {candidate: preparation.candidate, exception} : null;
  })));
  const redGreen = await inspectJob(row('Red-green regression evidence'), readLog, lines => proofRows(lines, revision));
  const candidates = new Set([...original, redGreen].filter(item => item.verified).map(item => item.candidate));
  if (candidates.size > 1) {
    for (const item of [...original, redGreen]) {
      item.verified = false;
      item.issue = 'Runner candidate revisions disagree';
    }
  }
  const gate = row('PR acceptance');
  const verified = original.every(item => item.verified) && redGreen.verified && candidates.size === 1;
  return {runId: run.id, attempt: run.run_attempt, conclusion: run.conclusion,
    gate: {...gate, verified: verified && !!gate.id}, original, redGreen,
    candidate: verified ? redGreen.candidate : null,
    runUrl: 'https://github.com/' + repository + '/actions/runs/' + run.id + '/attempts/' + run.run_attempt};
}

export async function collectIntegrityRun(run, revision, repository) {
  try {
    if (!positive(run?.id) || !positive(run.run_attempt) || !validRepository(repository)) throw Error('Invalid run');
    const endpoint = 'repos/' + repository + '/actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100';
    const pages = api(endpoint, true);
    if (!Array.isArray(pages) || !pages.length || pages.some(page => !Array.isArray(page.jobs) ||
        page.total_count !== pages[0].total_count)) throw Error('Incomplete job inventory');
    const jobs = pages.flatMap(page => page.jobs);
    if (jobs.length !== pages[0].total_count || new Set(jobs.map(job => job.id)).size !== jobs.length) throw Error('Incomplete job inventory');
    return await inspectIntegrityRun({run, revision, jobs, repository, readLog: async id => {
      const {stdout} = await exec('gh', ['api', 'repos/' + repository + '/actions/jobs/' + id + '/logs'],
        {encoding: 'utf8', timeout: 20000, maxBuffer: 32 * 1024 * 1024});
      return stdout;
    }});
  } catch {
    return {gate: {conclusion: 'unavailable'}, original: [], redGreen: {verified: false},
      issue: 'Acceptance job inventory not verified; open the upstream run directly'};
  }
}

function link(url, label) {
  return url ? '<a href="' + escapeHtml(url) + '">' + escapeHtml(label) + '</a>' : escapeHtml(label);
}

function jobStatus(row) {
  return escapeHtml(row.conclusion ?? 'unavailable') + ' — ' +
    (row.verified ? 'revision evidence matched' : 'revision evidence not verified') +
    (row.issue ? ': ' + escapeHtml(row.issue) : '');
}

function exceptionCell(row, revision) {
  if (!row.verified || !row.exception) return 'Applied exception not verified';
  const value = row.exception;
  if (value.approvalComment === null) return 'No exception applied';
  return 'Comment #' + escapeHtml(value.approvalComment) + ' · PR #' + escapeHtml(revision.number) +
    '<p>' + escapeHtml(value.reason) + '</p><pre>' + escapeHtml(value.replacedOriginalTestFiles.join('\n')) + '</pre>';
}

function proofRow(item, verified) {
  const behavior = item.kind === 'behavior';
  const outcome = phase => !verified ? 'Not verified' : item[phase] ? 'Confirmed' : 'Not confirmed';
  return '<tr><td>' + escapeHtml(item.kind) + '</td><td>' + escapeHtml(item.manifest) +
    '<p>' + escapeHtml(item.name ?? item.reason) + '</p>' +
    (behavior ? '<p>' + escapeHtml(item.reason) + '</p><code>' + escapeHtml(item.message) + '</code>' : '') +
    '<pre>' + escapeHtml(item.paths.join('\n')) + '</pre></td><td>' +
    (behavior ? outcome('red') : 'Not applicable — review reason') + '</td><td>' +
    (behavior ? outcome('green') : 'Not applicable') + '</td></tr>';
}

export function renderIntegrityEvidence(evidence, revision) {
  if (!evidence) return '';
  const red = evidence.redGreen;
  const rows = evidence.original.map(row => '<tr><td>' + link(row.url, row.name) + '</td><td>' +
    jobStatus(row) + '</td><td>' + exceptionCell(row, revision) + '</td></tr>').join('');
  const proofs = red.proofs ?? [];
  const proofTable = proofs.length ? '<table><thead><tr><th>Kind</th><th>Declaration, scope and reason</th><th>RED</th><th>GREEN</th></tr></thead><tbody>' +
    proofs.map(item => proofRow(item, red.verified)).join('') + '</tbody></table>' :
    '<p>' + (red.verified ? 'No behavioral proofs declared.' : 'Proof declarations not verified.') + '</p>';
  return '<section><h2>Test integrity and acceptance</h2><p>' +
    (evidence.runId ? link(evidence.runUrl, 'Acceptance run #' + evidence.runId + ' · attempt ' + evidence.attempt) : 'Acceptance run not verified') +
    '</p><p>GitHub final gate: ' + link(evidence.gate.url, evidence.gate.conclusion) + ' — ' +
    (evidence.gate.verified ? 'runner revision evidence matched' : 'revision evidence not verified') + '</p>' +
    (evidence.issue ? '<p>' + escapeHtml(evidence.issue) + '</p>' : '') +
    (evidence.candidate ? '<p>Reported merge candidate: <code>' + escapeHtml(evidence.candidate) + '</code></p>' : '') +
    '<p>Job conclusions come from GitHub. Proofs and exceptions are runner-reported evidence, not independent authorization. ' +
    'Missing logs or jobs are not passes. Partial reruns may omit earlier jobs. Check whether an approval was later revoked before merging.</p>' +
    '<h3>Original tests and applied exceptions</h3>' +
    (rows ? '<table><thead><tr><th>Suite</th><th>Job / evidence status</th><th>Exception applied at run time</th></tr></thead><tbody>' + rows + '</tbody></table>' :
      '<p>Original test evidence not verified.</p>') +
    '<h3>Red-green evidence</h3><p>' + link(red.url, red.name ?? 'Red-green regression evidence') + ': ' + jobStatus(red) +
    '</p>' + proofTable + '</section>';
}
