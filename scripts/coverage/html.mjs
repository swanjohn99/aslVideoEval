import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
const percentage = value => value?.percent == null ? 'unmeasured' : value.covered + '/' + value.total + ' (' + value.percent.toFixed(2) + '%)';
export function htmlReport(output, manifest, node, browser, combined, result) {
  const failures = result.failures.map(item => '<li><a href="#' + escape(item.file) + '-L' + (item.line || 1) + '">' + escape(item.file) + ':' + (item.line || 1) + '</a> ' + escape(item.metric + ': ' + item.reason) + '</li>').join('');
  const obligations = (result.obligations || []).map(item => '<li><a href="#' + escape(item.file) + '-L' + item.line + '">' + escape(item.file) + ':' + item.line + '</a> ' + escape(item.metric) + ' (' + (item.hits > 0 ? 'covered' : 'uncovered') + (item.sourceChanged ? ', changed source' : ', newly observed range') + ')</li>').join('');
  const rows = combined.files.map(file => {
    const nodeFile = node.files.find(item => item.file === file.file);
    const browserFile = browser.files.find(item => item.file === file.file);
    return '<tr><th><a href="#' + escape(file.file) + '">' + escape(file.file) + '</a></th>' + [nodeFile, browserFile, file].map(item => '<td>' + ['lines', 'functions', 'branches'].map(metric => escape(metric + ': ' + percentage(item.coverage[metric]))).join('<br>') + '</td>').join('') + '</tr>';
  }).join('');
  const sources = combined.files.map(file => {
    const lines = new Map(file.lines.map(item => [item.line, item]));
    const source = file.source.split('\n').map((text, index) => {
      const line = index + 1, evidence = lines.get(line);
      const state = evidence ? evidence.hits > 0 ? 'covered' : 'uncovered' : '';
      return '<span class="source-line ' + state + '" id="' + escape(file.file) + '-L' + line + '"><a href="#' + escape(file.file) + '-L' + line + '">' + line + '</a> <span class="hits">' + (evidence ? 'N:' + evidence.nodeHits + ' B:' + evidence.browserHits : '') + '</span> ' + escape(text) + '</span>';
    }).join('\n');
    return '<details id="' + escape(file.file) + '" open><summary>' + escape(file.file) + '</summary><pre>' + source + '</pre></details>';
  }).join('');
  const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Functional coverage</title><style>body{font:16px system-ui;margin:2rem;color:#172331;background:#fff}table{border-collapse:collapse;width:100%}th,td{border:1px solid #8995a3;padding:.5rem;text-align:left}.source-line{display:block;white-space:pre}.covered{background:#e4f5e4}.uncovered{background:#ffe1e1}.hits{display:inline-block;min-width:8rem}pre{overflow:auto}.source-line:target{outline:3px solid #0754a1}a{color:#064b91}summary{font-weight:bold;padding:1rem}</style><h1>Functional coverage: ' + (result.failures.length ? 'FAILED' : 'PASSED') + '</h1><p>Base <code>' + escape(manifest.base) + '</code><br>Candidate <code>' + escape(manifest.candidate) + '</code></p><p>Native Chromium and Node V8 are separate runtime evidence; combined counts are a union, never added percentages. V8 block ranges do not establish Boolean outcomes or correctness. Cloudflare workerd, extension and recorder native runtime coverage remains unmeasured.</p><h2>Failures</h2><ul>' + failures + '</ul><h2>Changed executable lines</h2><pre>' + escape(JSON.stringify(result.changed, null, 2)) + '</pre><h2>Changed or newly observed obligations</h2><ul>' + obligations + '</ul><h2>Scenarios and tooling</h2><pre>' + escape(JSON.stringify(manifest, null, 2)) + '</pre><h2>Runtime contributions</h2><table><thead><tr><th>File</th><th>Node</th><th>Chromium</th><th>Combined</th></tr></thead><tbody>' + rows + '</tbody></table><h2>Source context</h2>' + sources + '</html>';
  writeFileSync(join(output, 'coverage.html'), html);
  writeFileSync(join(output, 'summary.md'), '## Functional coverage: ' + (result.failures.length ? 'FAILED' : 'PASSED') + '\n\nBase: `' + manifest.base + '`  \nCandidate: `' + manifest.candidate + '`\n\n' + result.failures.length + ' regressions; ' + result.changed.length + ' files with changed executable lines.\n\n' + result.failures.slice(0, 40).map(item => '- ' + item.file + ':' + (item.line || 1) + ' — ' + item.reason).join('\n') + '\n');
}
