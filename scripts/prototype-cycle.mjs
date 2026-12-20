import {execFileSync} from 'node:child_process';
import {readFileSync, appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {github} from './deployment-policy.mjs';

const zero = '0'.repeat(40);
const validSha = value => /^[a-f0-9]{40}$/.test(value || '');

export async function archiveAndRefresh({expected, main, integrated, outstanding, frozen, archive, api}) {
  if (![expected,main,integrated,frozen].every(validSha) || frozen !== expected ||
      !Array.isArray(outstanding) || outstanding.length || !/^prototype-archive\/[a-zA-Z0-9.-]+$/.test(archive))
    throw Error('Refresh requires a frozen accepted head, integrated commit and no unresolved work.');
  await api.integration(integrated, main);
  if (await api.head('prototype') !== expected) throw Error('Prototype moved before archival.');
  await api.createTag(archive, expected);
  if (await api.tag(archive) !== expected) throw Error('Archive verification failed; prototype preserved.');
  // GitHub updateRefs checks every beforeOid and applies the changes atomically.
  // This also detects main advancing, or the archive being altered/deleted.
  await api.update([
    {name:'refs/tags/' + archive, beforeOid:expected, afterOid:expected},
    {name:'refs/heads/main', beforeOid:main, afterOid:main},
    {name:'refs/heads/prototype', beforeOid:expected, afterOid:main, force:true}
  ]);
  if (await api.head('prototype') !== main) throw Error('Prototype changed after refresh; do not deploy this candidate.');
  await api.redeploy(main);
  return {archive, accepted:expected, main};
}

export async function graphqlUpdate(updates, {githubApi = github, fetchImpl = fetch, env = process.env} = {}) {
  const isProtectedMainGuard = ref => ref.name === 'refs/heads/main' && ref.beforeOid === ref.afterOid;
  const mainGuards = updates.filter(isProtectedMainGuard);
  const refUpdates = updates.filter(ref => !isProtectedMainGuard(ref));
  for (const guard of mainGuards) {
    if ((await githubApi('git/ref/heads/main')).object.sha !== guard.beforeOid)
      throw Error('Main advanced; rerun the current main workflow.');
  }
  const repository = await githubApi('');
  const response = await fetchImpl('https://api.github.com/graphql', {
    method:'POST',
    headers:{Authorization:'Bearer ' + env.GH_TOKEN, 'Content-Type':'application/json', 'User-Agent':'aslVideoEval-prototype-cycle'},
    body:JSON.stringify({query:'mutation($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}',
      variables:{input:{repositoryId:repository.node_id, refUpdates}}}), signal:AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.errors?.length || !data.data?.updateRefs) {
    const detail = data.errors?.map(error => error.message).filter(Boolean).join('; ') || ('HTTP ' + response.status);
    throw Error('Atomic ref update failed (' + detail + '); inspect preserved archive and branch before retrying.');
  }
  for (const guard of mainGuards) {
    if ((await githubApi('git/ref/heads/main')).object.sha !== guard.afterOid)
      throw Error('Main advanced during ref update; rerun the current main workflow.');
  }
}

function readIntegrationRecord(recordPath, actor) {
  let record;
  try {
    record = JSON.parse(readFileSync(recordPath, 'utf8'));
  } catch {
    throw Error('Main must contain a valid owner-reviewed docs/prototype-integration.json record.');
  }
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      !validSha(record.accepted_sha) || record.owner !== actor) {
    throw Error('Main must contain the owner-reviewed integration record with a valid accepted_sha.');
  }
  return record;
}

async function freezePrototype({head, tag, update, appendSummary}) {
  const accepted = await head('prototype');
  if (!validSha(accepted)) throw Error('A valid remote prototype head SHA is required to freeze.');
  await update([
    {name:'refs/heads/prototype', beforeOid:accepted, afterOid:accepted},
    {name:'refs/tags/prototype-accepted/' + accepted, beforeOid:zero, afterOid:accepted}
  ]);
  if (await tag('prototype-accepted/' + accepted) !== accepted) throw Error('Frozen SHA verification failed.');
  appendSummary('\nFrozen accepted prototype SHA `' + accepted + '` at tag `prototype-accepted/' + accepted + '`.\n');
  return {accepted, tag:'prototype-accepted/' + accepted};
}

async function verifyIntegration(githubApi, ownerLogin, integrated, latest) {
  const comparison = await githubApi('compare/' + integrated + '...' + latest);
  if (!['ahead','identical'].includes(comparison.status)) throw Error('Integration commit is not on captured main.');
  const checks = await githubApi('commits/' + integrated + '/check-runs?per_page=100');
  const gate = checks.check_runs.filter(check => check.name === 'PR acceptance').sort((a,b) => b.id-a.id)[0];
  if (!gate || gate.app?.slug !== 'github-actions' || gate.conclusion !== 'success') throw Error('Integrated revision has no passing PR acceptance check.');
  // Any open PR from prototype represents unresolved work; do not reset it.
  const prs = await githubApi('pulls?state=open&head=' + ownerLogin + ':prototype&per_page=100');
  if (prs.length) throw Error('Prototype has an open pull request; resolve outstanding work first.');
}

export async function runCycle({
  env = process.env,
  recordPath = 'docs/prototype-integration.json',
  capturedHead = () => execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim(),
  githubApi = github,
  updateRefs = graphqlUpdate
} = {}) {
  if (env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch')
    throw Error('Cycle management is owner-triggered on main only.');
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const actor = env.GITHUB_ACTOR;
  const repository = await githubApi('');
  if (actor !== repository.owner.login) throw Error('Only the repository owner can manage the prototype cycle.');
  const captured = capturedHead();
  const head = async name => (await githubApi('git/ref/heads/' + name)).object.sha;
  if (await head('main') !== captured) throw Error('Main advanced; rerun the current main workflow.');
  const mode = event.inputs?.operation;
  const tag = async name => (await githubApi('git/ref/tags/' + name)).object.sha;
  const createTag = async (name, value) => githubApi('git/refs', {method:'POST', body:JSON.stringify({ref:'refs/tags/' + name,sha:value})});
  const appendSummary = text => { if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text); };
  let result = {main:captured};
  if (mode === 'initialize') {
    // An existing branch causes the atomic create to fail; never reset it here.
    await updateRefs([
      {name:'refs/heads/main',beforeOid:captured,afterOid:captured},
      {name:'refs/tags/prototype-base/' + captured,beforeOid:zero,afterOid:captured},
      {name:'refs/heads/prototype',beforeOid:zero,afterOid:captured}
    ]);
  } else if (mode === 'freeze') {
    return freezePrototype({head, tag, update:updateRefs, appendSummary});
  } else if (mode === 'refresh') {
    const record = readIntegrationRecord(recordPath, actor);
    const expected = record.accepted_sha;
    const api = {
      head, tag, createTag, update:updateRefs,
      integration:(integrated, latest) => verifyIntegration(githubApi, repository.owner.login, integrated, latest),
      redeploy:async () => {}
    };
    result = await archiveAndRefresh({expected, main:captured, integrated:record.integrated_sha,
      outstanding:record.unresolved_work, frozen:await tag('prototype-accepted/' + expected),
      archive:'prototype-archive/' + env.GITHUB_RUN_ID + '-' + env.GITHUB_RUN_ATTEMPT + '-' + expected, api});
  } else throw Error('Select initialize, freeze or refresh.');
  if (await head('prototype') !== captured) throw Error('Prototype no longer equals captured main; no deployment requested.');
  await githubApi('actions/workflows/deploy-prototype.yml/dispatches', {method:'POST',body:JSON.stringify({ref:'main',inputs:{expected_sha:captured}})});
  appendSummary('\nPrototype now equals captured main `' + captured + '`. Explicit deployment requested; verify the isolated deployment run before calling the site available.\n');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await runCycle();
