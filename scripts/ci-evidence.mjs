// Run exclusively from an immutable trusted base. This observer has no skip output.
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID, verify} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parse} from 'yaml';
import {originalCommands} from './original-test-integrity.mjs';
import {plan, requiredJobs, validationPlan} from './preflight-plan.mjs';
import {experimentalRef} from './preflight-receipt.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const oid = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args],
  {encoding:'utf8', stdio:'pipe'}).trim();

export function inventory(source) {
  const workflow = parse(source);
  const groups = requiredJobs(workflow).flatMap(name => {
    const matrix = workflow.jobs[name].strategy?.matrix;
    if (!matrix) return [name];
    const axis = name === 'static' ? 'tool' : 'suite';
    if (Object.keys(matrix).length !== 1 || !matrix[axis]?.length) throw Error('Unsupported matrix');
    return matrix[axis].map(value => name + ':' + value);
  });
  if (!groups.length || new Set(groups).size !== groups.length) throw Error('Invalid inventory');
  return {groups, plan:digest([...plan(workflow, originalCommands)])};
}

// The protected provider resolves these inputs from its own PR lookup, never the webhook body.
export function inspectCandidate({repository, number, headRef, baseRef, head, base, tree}) {
  if (![head, base, tree].every(oid) || git('rev-parse','HEAD') !== base ||
      git('merge-tree','--write-tree',base,head) !== tree) throw Error('Unconfirmed integration tree');
  const workflow = '.github/workflows/pr-acceptance.yml';
  const protectedChange = Boolean(git('diff','--name-only',base,tree,'--',
    '.github','scripts','config','package.json','package-lock.json','eslint.config.js'));
  const classification = validationPlan(base, head);
  const policy = git('rev-parse', base + ':scripts');
  const trusted = inventory(git('show', base + ':' + workflow));
  return {repository, number, headRef, baseRef, head, base, tree, policy, protectedChange,
    workflow:git('rev-parse', base + ':' + workflow), lock:git('rev-parse', tree + ':package-lock.json'),
    groups:trusted.groups, plan:digest([trusted.plan,classification]),
    scope:classification.checks.includes('full') ? 'full' : 'content'};
}

function restriction(pr, number) {
  if (pr?.headRef === 'prototype' && pr.baseRef === 'main') return 'forbidden';
  if (pr?.protectedChange) return 'policy-change';
  if (!pr?.headRef || experimentalRef(pr.headRef) || pr.baseRef !== 'main' ||
      !pr.repository || pr.number !== number || !Number.isSafeInteger(number) ||
      ![pr.head,pr.base,pr.tree,pr.policy,pr.workflow,pr.lock].every(oid) ||
      !pr.plan || !pr.groups?.length || pr.scope !== 'full') return 'ineligible';
}

function binding(pr, toolchain, environment) {
  const {repository, number, head, base, headRef, baseRef, tree, workflow, lock,
    policy, plan:planId, groups, scope} = pr;
  return {repository, number, head, base, headRef, baseRef, tree, workflow, lock,
    policy, plan:planId, groups:[...groups], scope, toolchain, environment};
}

function verdict(envelope, request, key) {
  const invalid = 'invalid-evidence';
  try {
    const {body, signature} = envelope;
    if (typeof body !== 'string' || !verify(null, Buffer.from(body), key, signature)) return invalid;
    const record = JSON.parse(body);
    if (!isDeepStrictEqual(record.request, request)) return invalid;
    const {results} = record;
    if (request.groups.some(name => results[name] === 'failure')) return 'failed';
    if (!isDeepStrictEqual(Object.keys(results).sort(), [...request.groups].sort())) return invalid;
    return request.groups.every(name => results[name] === 'success') ? 'verified' : invalid;
  } catch {
    return invalid;
  }
}

const fallback = reason => ({hosted:true, reason});

export function createObserver({publicKey, toolchain, environment, current, execute, publish}) {
  const runs = new Map();

  async function submit(inputs) {
    const request = {...inputs, run:randomUUID()};
    const evidence = await execute(structuredClone(request));
    const reason = verdict(evidence, request, publicKey);
    const latest = await current(inputs.number);
    if (restriction(latest, inputs.number) ||
        !isDeepStrictEqual(inputs, binding(latest, toolchain, environment))) return fallback('stale');
    const decision = {...request, ...fallback(reason)};
    try {
      await publish(structuredClone(decision));
    } catch {
      return {...decision, published:false};
    }
    return decision;
  }

  return async (event, number) => {
    if (event !== 'pull_request') return fallback('event');
    try {
      if (!toolchain || !environment || publicKey?.asymmetricKeyType !== 'ed25519') return fallback('configuration');
      const pr = await current(number);
      const blocked = restriction(pr, number);
      if (blocked) return fallback(blocked);
      const inputs = binding(pr, toolchain, environment);
      const id = digest(inputs);
      if (!runs.has(id)) runs.set(id, submit(inputs));
      const result = await runs.get(id);
      return structuredClone(result);
    } catch {
      return fallback('unavailable');
    }
  };
}
