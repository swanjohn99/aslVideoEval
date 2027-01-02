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
  // Compare prototype and both tags atomically. Protected main is checked before and after.
  await api.update([
    {name:'refs/tags/' + archive, beforeOid:expected, afterOid:expected},
    {name:'refs/heads/main', beforeOid:main, afterOid:main},
    {name:'refs/heads/prototype', beforeOid:expected, afterOid:main, force:true},
    {name:'refs/tags/prototype-accepted/' + expected, beforeOid:expected, afterOid:expected}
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

function readIntegrationRecord() {
  const guidance = 'Refresh requires an owner-reviewed docs/prototype-integration.json on main. ' +
    'See PROTOTYPE.md for the required fields. For an untouched branch behind main, choose sync.';
  let record;
  try {
    record = JSON.parse(readFileSync('docs/prototype-integration.json', 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    throw Error(guidance, {cause:error});
  }
  if (!validSha(record?.accepted_sha) || !validSha(record.integrated_sha) ||
      !Array.isArray(record.unresolved_work) || !record.owner) throw Error(guidance);
  return record;
}

async function resolveDirectShas(inputs, main, api) {
  const rawExpected = typeof inputs.expected_sha === 'string' ? inputs.expected_sha.trim() : '';
  const rawIntegrated = typeof inputs.integrated_sha === 'string' ? inputs.integrated_sha.trim() : '';
  const expected = rawExpected || await api.head('prototype');
  const integrated = rawIntegrated || (api.defaultIntegrated ? await api.defaultIntegrated(main) : main);
  if (!validSha(expected) || !validSha(integrated))
    throw Error('Supply exact accepted and integrated SHAs and confirm no unresolved work.');
  return {expected, integrated};
}

export async function directRefresh(inputs, main, api) {
  if (inputs.no_unresolved_work !== 'true')
    throw Error('Supply exact accepted and integrated SHAs and confirm no unresolved work.');
  const {expected, integrated} = await resolveDirectShas(inputs, main, api);
  await api.integration(integrated, main);
  if (await api.open('outgoing') || await api.open('incoming'))
    throw Error('Resolve all PRs from or targeting prototype before refresh.');
  if (await api.head('prototype') !== expected) throw Error('Prototype moved before freeze.');
  if (await api.accepted(expected) === null) await api.freeze(expected);
  const frozen = await api.accepted(expected);
  if (frozen !== expected) throw Error('Accepted tag does not match prototype.');
  return {expected, integrated, frozen, outstanding:[]};
}

async function refresh({event, actor, captured, head, tag, createTag, freeze}) {
  const open = async direction => {
    const filter = direction === 'incoming' ? 'base=prototype' : 'head=' + actor + ':prototype';
    const pulls = await github('pulls?state=open&' + filter + '&per_page=1');
    if (!Array.isArray(pulls)) throw Error('Cannot verify open pull requests.');
    return pulls.length > 0;
  };
  const api = {
    head, tag, createTag, update:graphqlUpdate, freeze, open,
    accepted:async sha => {
      const name = 'prototype-accepted/' + sha;
      const matches = await github('git/matching-refs/tags/' + name);
      if (Array.isArray(matches) && matches.length === 0) return null;
      return tag(name);
    },
    defaultIntegrated:async latest => {
      const pulls = await github('commits/' + latest + '/pulls');
      const pr = Array.isArray(pulls)
        ? pulls.find(item => item.merged_at && item.base?.ref === 'main' && validSha(item.head?.sha))
        : null;
      return pr ? pr.head.sha : latest;
    },
    integration:async (integrated, latest) => {
      const comparison = await github('compare/' + integrated + '...' + latest);
      if (!['ahead','identical'].includes(comparison.status)) throw Error('Integration commit is not on captured main.');
      const checks = await github('commits/' + integrated + '/check-runs?per_page=100');
      const gate = checks.check_runs.filter(check => check.name === 'PR acceptance').sort((a,b) => b.id-a.id)[0];
      if (!gate || gate.app?.slug !== 'github-actions' || gate.conclusion !== 'success') throw Error('Integrated revision has no passing PR acceptance check.');
    },
    redeploy:async () => {}
  };
  const direct = Boolean(event.inputs.integrated_sha || event.inputs.no_unresolved_work === 'true');
  let expected = event.inputs.expected_sha;
  let evidence;
  if (direct) {
    evidence = await directRefresh(event.inputs, captured, api);
    expected = evidence.expected;
  } else {
    const record = readIntegrationRecord();
    if (record.accepted_sha !== expected || record.owner !== actor)
      throw Error('Main must contain the owner-reviewed integration record for this accepted SHA.');
    if (await open('incoming') || await open('outgoing')) throw Error('Resolve open prototype PRs first.');
    evidence = {integrated:record.integrated_sha,outstanding:record.unresolved_work,frozen:await tag('prototype-accepted/' + expected)};
  }
  const result = await archiveAndRefresh({expected,main:captured,...evidence,
    archive:'prototype-archive/' + process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT + '-' + expected, api});
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '## Prototype refresh', 'Owner: ' + actor, 'Accepted: ' + expected, 'Integrated: ' + evidence.integrated,
    'No unresolved work confirmed by ' + (direct ? 'owner dispatch' : 'reviewed record'),
    'Archive: ' + result.archive, ''
  ].join('\n\n'));
}

async function freezePrototype(input, {head, freeze, tag}) {
  const assertion = typeof input === 'string' ? input.trim() : input;
  const automatic = assertion === undefined || assertion === '';
  let resolved;
  let result = 'Failed before creating a tag';
  try {
    const tip = await head('prototype').catch(cause => {
      throw Error('Cannot resolve remote prototype HEAD. Check branch existence and repository access.', {cause});
    });
    if (typeof tip !== 'string' || !validSha(tip) || tip === zero)
      throw Error('Cannot resolve remote prototype HEAD. Verify refs/heads/prototype and retry.');
    resolved = tip;
    if (!automatic && (typeof assertion !== 'string' || !validSha(assertion)))
      throw Error('Supply a full 40-character lowercase SHA or leave expected_sha blank.');
    if (!automatic && assertion !== resolved)
      throw Error('Expected SHA differs from remote prototype HEAD. Review the current commit before retrying.');

    result = 'Failed to confirm freeze. Inspect the accepted tag before retrying.';
    await freeze(resolved);
    if (await tag('prototype-accepted/' + resolved) !== resolved) throw Error('Frozen SHA verification failed.');
    result = 'Success';
  } finally {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '## Prototype freeze',
      'Remote prototype HEAD: ' + (resolved || 'unavailable'),
      'Input: ' + (automatic ? 'automatic capture' : 'explicit assertion'),
      'Result: ' + result, ''
    ].join('\n\n'));
  }
}

export async function resolveRetireFreezeExpected(input, {head}) {
  const assertion = typeof input === 'string' ? input.trim() : input;
  return assertion === undefined || assertion === '' ? head('prototype') : assertion;
}

export async function retirePrototypeFreeze(expected, main, {head, tag, update}) {
  if (!validSha(expected) || expected === zero) throw Error('Supply the exact frozen prototype SHA.');
  if (await head('prototype') !== expected) throw Error('Prototype moved before freeze retirement.');
  const accepted = 'prototype-accepted/' + expected;
  if (await tag(accepted) !== expected) throw Error('Accepted tag does not match the frozen prototype.');
  const retired = 'prototype-retired/' + expected;
  await update([
    {name:'refs/heads/main', beforeOid:main, afterOid:main},
    {name:'refs/heads/prototype', beforeOid:expected, afterOid:expected},
    {name:'refs/tags/' + accepted, beforeOid:expected, afterOid:expected},
    {name:'refs/tags/' + retired, beforeOid:zero, afterOid:expected}
  ]);
  if (await tag(retired) !== expected) throw Error('Freeze retirement tag verification failed.');
  return retired;
}

async function main() {
  if (process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch')
    throw Error('Cycle management is owner-triggered on main only.');
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const actor = process.env.GITHUB_ACTOR;
  const repository = await github('');
  if (actor !== repository.owner.login) throw Error('Only the repository owner can manage the prototype cycle.');
  const captured = execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim();
  const head = async name => (await github('git/ref/heads/' + name)).object.sha;
  if (await head('main') !== captured) throw Error('Main advanced; rerun the current main workflow.');
  const mode = process.argv[2] === '--freeze' ? 'freeze' : event.inputs.operation;
  const tag = async name => (await github('git/ref/tags/' + name)).object.sha;
  const createTag = async (name, value) => github('git/refs', {method:'POST', body:JSON.stringify({ref:'refs/tags/' + name,sha:value})});
  const requireNoOutgoingPR = async () => {
    const prs = await github('pulls?state=open&head=' + repository.owner.login + ':prototype&per_page=100');
    if (prs.length) throw Error('Prototype has an open pull request. Resolve outstanding work first.');
  };
  const freeze = sha => graphqlUpdate([
    {name:'refs/heads/prototype',beforeOid:sha,afterOid:sha},
    {name:'refs/tags/prototype-accepted/' + sha,beforeOid:zero,afterOid:sha}
  ]);
  if (mode === 'initialize') {
    // An existing branch causes the atomic create to fail; never reset it here.
    await graphqlUpdate([
      {name:'refs/heads/main',beforeOid:captured,afterOid:captured},
      {name:'refs/tags/prototype-base/' + captured,beforeOid:zero,afterOid:captured},
      {name:'refs/heads/prototype',beforeOid:zero,afterOid:captured}
    ]);
  } else if (mode === 'sync') {
    const current = await head('prototype');
    if (!validSha(current)) throw Error('Invalid prototype head.');
    const comparison = await github('compare/' + current + '...' + captured);
    if (!['ahead', 'identical'].includes(comparison.status))
      throw Error('Cannot fast-forward prototype. Review unique work before continuing.');
    const accepted = await github('git/matching-refs/tags/prototype-accepted/' + current);
    if (accepted.length) throw Error('Prototype is frozen. Complete integration and use refresh.');
    await requireNoOutgoingPR();
    const incoming = await github('pulls?state=open&base=prototype&per_page=1');
    if (incoming.length) throw Error('Resolve the open pull request targeting prototype before sync.');
    await graphqlUpdate([
      {name:'refs/heads/main', beforeOid:captured, afterOid:captured},
      {name:'refs/heads/prototype', beforeOid:current, afterOid:captured, force:false}
    ]);
  } else if (mode === 'freeze') {
    return freezePrototype(event.inputs?.expected_sha, {head, freeze, tag});
  } else if (mode === 'retire-freeze') {
    const expected = await resolveRetireFreezeExpected(event.inputs?.expected_sha, {head});
    const retired = await retirePrototypeFreeze(expected, captured, {head, tag, update:graphqlUpdate});
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\nPrototype freeze retired with \`${retired}\`. The next prototype change must pass normal startup and preflight.\n`);
    return;
  } else if (mode === 'refresh') {
    await refresh({event, actor, captured, head, tag, createTag, freeze});
  } else throw Error('Select initialize, sync, freeze, retire-freeze or refresh.');
  if (await head('prototype') !== captured) throw Error('Prototype no longer equals captured main; no deployment requested.');
  await github('actions/workflows/deploy-prototype.yml/dispatches', {method:'POST',body:JSON.stringify({ref:'main',inputs:{expected_sha:captured}})});
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nPrototype now equals captured main `' + captured + '`. Explicit deployment requested; verify the isolated deployment run before calling the site available.\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
