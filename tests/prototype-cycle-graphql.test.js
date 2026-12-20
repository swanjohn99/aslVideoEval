import test from 'node:test';
import assert from 'node:assert/strict';
import * as cycle from '../scripts/prototype-cycle.mjs';

const zero = '0'.repeat(40);
const mainSha = 'a'.repeat(40);
const movedSha = 'b'.repeat(40);
const acceptedSha = 'c'.repeat(40);

function makeDeps({mainHeads = [mainSha, mainSha], graphqlResponse = {ok: true, status: 200, json: async () => ({data: {updateRefs: {clientMutationId: null}}})}} = {}) {
  const calls = [];
  let headIndex = 0;
  const fetchCalls = [];
  return {
    calls,
    fetchCalls,
    deps: {
      env: {GH_TOKEN: 'synthetic-token', GITHUB_REPOSITORY: 'owner/repo'},
      githubApi: async endpoint => {
        calls.push({kind: 'github', endpoint});
        if (endpoint === '') return {node_id: 'R_synthetic'};
        if (endpoint === 'git/ref/heads/main') {
          const sha = mainHeads[Math.min(headIndex++, mainHeads.length - 1)];
          return {object: {sha}};
        }
        throw Error('Unexpected endpoint: ' + endpoint);
      },
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        fetchCalls.push({url, headers: options.headers, body});
        calls.push({kind: 'graphql', refUpdates: body.variables.input.refUpdates});
        return graphqlResponse;
      }
    }
  };
}

test('graphqlUpdate verifies protected main no-op guard via REST instead of sending refs/heads/main to updateRefs', async () => {
  assert.equal(typeof cycle.graphqlUpdate, 'function', 'graphqlUpdate must be exported for GraphQL ref-update verification');
  const {calls, fetchCalls, deps} = makeDeps();
  await cycle.graphqlUpdate([
    {name: 'refs/heads/main', beforeOid: mainSha, afterOid: mainSha},
    {name: 'refs/tags/prototype-base/' + mainSha, beforeOid: zero, afterOid: mainSha},
    {name: 'refs/heads/prototype', beforeOid: zero, afterOid: mainSha}
  ], deps);

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://api.github.com/graphql');
  assert.deepEqual(fetchCalls[0].body.variables.input.refUpdates, [
    {name: 'refs/tags/prototype-base/' + mainSha, beforeOid: zero, afterOid: mainSha},
    {name: 'refs/heads/prototype', beforeOid: zero, afterOid: mainSha}
  ]);
  assert.deepEqual(
    calls.map(entry => entry.kind === 'github' ? entry.endpoint : 'graphql'),
    ['git/ref/heads/main', '', 'graphql', 'git/ref/heads/main']
  );
});

test('graphqlUpdate rejects before mutating when protected main advanced', async () => {
  assert.equal(typeof cycle.graphqlUpdate, 'function', 'graphqlUpdate must be exported for GraphQL ref-update verification');
  const {fetchCalls, deps} = makeDeps({mainHeads: [movedSha]});
  await assert.rejects(
    cycle.graphqlUpdate([
      {name: 'refs/heads/main', beforeOid: mainSha, afterOid: mainSha},
      {name: 'refs/heads/prototype', beforeOid: zero, afterOid: mainSha}
    ], deps),
    /Main advanced/
  );
  assert.equal(fetchCalls.length, 0);
});

test('graphqlUpdate rejects if protected main advances during updateRefs', async () => {
  assert.equal(typeof cycle.graphqlUpdate, 'function', 'graphqlUpdate must be exported for GraphQL ref-update verification');
  const {fetchCalls, deps} = makeDeps({mainHeads: [mainSha, movedSha]});
  await assert.rejects(
    cycle.graphqlUpdate([
      {name: 'refs/heads/main', beforeOid: mainSha, afterOid: mainSha},
      {name: 'refs/heads/prototype', beforeOid: zero, afterOid: mainSha}
    ], deps),
    /Main advanced/
  );
  assert.equal(fetchCalls.length, 1);
});

test('graphqlUpdate keeps unprotected no-op guards in the atomic updateRefs payload', async () => {
  assert.equal(typeof cycle.graphqlUpdate, 'function', 'graphqlUpdate must be exported for GraphQL ref-update verification');
  const {fetchCalls, deps} = makeDeps();
  await cycle.graphqlUpdate([
    {name: 'refs/heads/prototype', beforeOid: acceptedSha, afterOid: acceptedSha},
    {name: 'refs/tags/prototype-accepted/' + acceptedSha, beforeOid: zero, afterOid: acceptedSha}
  ], deps);

  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(fetchCalls[0].body.variables.input.refUpdates, [
    {name: 'refs/heads/prototype', beforeOid: acceptedSha, afterOid: acceptedSha},
    {name: 'refs/tags/prototype-accepted/' + acceptedSha, beforeOid: zero, afterOid: acceptedSha}
  ]);
});

test('graphqlUpdate surfaces GraphQL error messages for actionable CI diagnostics', async () => {
  assert.equal(typeof cycle.graphqlUpdate, 'function', 'graphqlUpdate must be exported for GraphQL ref-update verification');
  const {deps} = makeDeps({
    graphqlResponse: {
      ok: true,
      status: 200,
      json: async () => ({
        data: {updateRefs: null},
        errors: [{message: "Branch 'refs/heads/main' is protected: Changes must be made through a pull request.."}]
      })
    }
  });
  await assert.rejects(
    cycle.graphqlUpdate([{name: 'refs/heads/prototype', beforeOid: zero, afterOid: mainSha}], deps),
    /Atomic ref update failed.*Branch 'refs\/heads\/main' is protected/
  );
});
