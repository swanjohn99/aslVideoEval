import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

function renderReport(architecture, duplication, {commit='unknown', generated=new Date().toISOString(), errors=[]}={}) {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const n = v => Number.isFinite(v) ? v.toLocaleString('en-US') : 'Unavailable';
  const modules = architecture?.modules ?? [];
  const violations = architecture?.summary?.violations ?? [];
  const clones = duplication?.duplicates ?? [];
  const stats = duplication?.statistics?.total ?? {};
  const cycle = v => (v.cycle ?? []).map(x => typeof x === 'string' ? x : x.name ?? x.resolved ?? x.source ?? '').filter(Boolean);
  const rows = xs => xs.map(x => `<tr data-filter>${x}</tr>`).join('');
  const table = (headers, body) => `<div class="table-wrap"><table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const empty = (available, label) => `<p class="muted">${available ? `No ${esc(label)} reported.` : 'Report unavailable — see audit status above.'}</p>`;
  const architectureTable = vs => vs.length ? table(['Rule / severity','From','To','Dependency path'], rows(vs.map(v=>`<td><strong>${esc(v.rule?.name)}</strong><br>${esc(v.rule?.severity)}</td><td>${esc(v.from)}</td><td>${esc(v.to)}</td><td>${esc(cycle(v).join(' → '))}</td>`))) : empty(architecture, 'violations');
  const counts = new Map();
  for (const clone of clones) for (const file of new Set([clone.firstFile?.name,clone.secondFile?.name].filter(Boolean))) counts.set(file,(counts.get(file)??0)+1);
  const hotspots = [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  const incoming = new Map();
  for (const m of modules) for (const d of m.dependencies ?? []) {
    const key = d.resolved ?? d.module;
    if (!incoming.has(key)) incoming.set(key,[]);
    incoming.get(key).push(m.source);
  }
  const location = f => `${f?.name ?? 'Unknown file'}:${f?.start ?? f?.startLoc?.line ?? '?'}–${f?.end ?? f?.endLoc?.line ?? '?'}`;
  const cards = [['Modules analyzed',architecture ? n(architecture.summary.totalCruised ?? modules.length) : 'Unavailable'],['Architecture findings',architecture ? n(violations.length) : 'Unavailable'],['Files scanned for clones',n(stats.sources)],['Duplicate pairs',duplication ? n(clones.length) : 'Unavailable'],['Duplicated lines',n(stats.duplicatedLines)],['Duplication rate',Number.isFinite(stats.percentage) ? `${stats.percentage}%` : 'Unavailable']];
  const dependencyList = list => list.length ? `<ul>${list.map(d=>`<li>${esc(d)}</li>`).join('')}</ul>` : '<p class="muted">None</p>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ClipResponse · Code quality report</title>
<style>
:root{color-scheme:light dark;--bg:#f5f7fa;--panel:#fff;--text:#172638;--muted:#526579;--line:#d5dce5;--accent:#24599a}
@media(prefers-color-scheme:dark){:root{--bg:#121a25;--panel:#1d2835;--text:#e6edf6;--muted:#aabbd0;--line:#405064;--accent:#93c5fd}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}main{max-width:1280px;margin:auto;padding:28px}h1,h2,h3{line-height:1.2}h1{margin-bottom:8px}h2{margin-top:0}section{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:20px;margin:20px 0}a{color:var(--accent)}.muted{color:var(--muted)}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}.metric{border:1px solid var(--line);border-radius:8px;padding:14px}.metric strong{display:block;font-size:25px}.controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}input,button{font:inherit;border:1px solid var(--line);border-radius:6px;padding:8px;background:var(--panel);color:var(--text)}input{min-width:min(100%,300px)}button,summary{cursor:pointer}table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{background:var(--bg)}.table-wrap{overflow:auto}details{border-bottom:1px solid var(--line);padding:10px 0}summary{font-weight:600;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:12px;border-radius:6px}code{font-family:ui-monospace,monospace}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px}.status{border-left:4px solid #b7791f;padding-left:12px}li{overflow-wrap:anywhere}[hidden]{display:none!important}
</style></head><body><main>
<header><h1>ClipResponse · Code quality report</h1><p class="muted">Advisory audit · commit <code>${esc(commit)}</code> · generated ${esc(generated)}</p></header>
${errors.length ? `<section class="status"><h2>Incomplete audit</h2><ul>${errors.map(e=>`<li>${esc(e)}</li>`).join('')}</ul><p>Missing results are not treated as zero findings.</p></section>`:''}
<section><h2>Summary</h2><div class="cards">${cards.map(([label,val])=>`<div class="metric"><span class="muted">${esc(label)}</span><strong>${esc(val)}</strong></div>`).join('')}</div><p class="muted">Architecture scope: web, cloudflare, shared. Duplication additionally scans recorder source, scripts and extension. Findings do not establish that a refactor is necessary.</p></section>
<nav aria-label="Report sections"><a href="#architecture">Architecture</a> · <a href="#cycles">Cycles</a> · <a href="#duplicates">Duplicates</a> · <a href="#hotspots">Hotspots</a> · <a href="#dependencies">Dependency explorer</a></nav>
<section class="controls"><label for="search">Filter report</label><input id="search" type="search" placeholder="File, rule or code fragment"><button id="expand" type="button">Expand visible details</button><button id="collapse" type="button">Collapse details</button><span id="matches" class="muted" aria-live="polite"></span></section>
<section id="architecture"><h2>Architecture violations</h2>${architectureTable(violations.filter(v=>v.rule?.name!=='no-circular'))}</section>
<section id="cycles"><h2>Circular dependencies</h2>${architectureTable(violations.filter(v=>v.rule?.name==='no-circular'||cycle(v).length>0))}<p class="muted">A cycle may be reported for more than one edge.</p></section>
<section id="duplicates"><h2>Duplicate code</h2>${clones.length ? clones.map((c,i)=>`<details data-filter><summary>Pair ${i+1} · ${esc(c.format??'')} · ${esc(c.lines??'?')} lines · ${esc(location(c.firstFile))} ↔ ${esc(location(c.secondFile))}</summary><div class="pair"><div><h3>First location</h3><code>${esc(location(c.firstFile))}</code></div><div><h3>Second location</h3><code>${esc(location(c.secondFile))}</code></div></div><h3>Reported matching fragment</h3><pre><code>${esc(c.fragment??'Fragment not supplied by scanner.')}</code></pre></details>`).join('') : empty(duplication,'duplicate pairs')}</section>
<section id="hotspots"><h2>Duplication hotspots</h2><p class="muted">Ranked by reported pairs touching each file, not unique duplicated lines.</p>${hotspots.length ? table(['File','Pairs'], rows(hotspots.map(([file,count])=>`<td>${esc(file)}</td><td>${n(count)}</td>`))) : empty(duplication,'hotspots')}</section>
<section id="dependencies"><h2>Dependency explorer</h2><p class="muted">Search for a module and expand it to inspect the graph's incoming and outgoing edges. External targets may have no scanned source module.</p>${modules.length ? modules.map(m=>`<details data-filter><summary>${esc(m.source)} · ${(m.dependencies??[]).length} outgoing / ${(incoming.get(m.source)??[]).length} incoming</summary><div class="pair"><div><h3>Imports</h3>${dependencyList((m.dependencies??[]).map(d=>(d.resolved??d.module??'Unknown')+(d.couldNotResolve?' (unresolved)':'')))}</div><div><h3>Imported by</h3>${dependencyList(incoming.get(m.source)??[])}</div></div></details>`).join('') : empty(architecture,'modules')}</section>
<section><h2>Review guidance</h2><p>Review circular dependencies and cross-runtime imports before defining stricter boundaries. Inspect duplicate pairs before extracting shared logic: intentional similarity and generated or fixture code may not merit reuse. Hotspots are a starting point, not a priority verdict.</p></section>
</main><script>
const items=[...document.querySelectorAll('[data-filter]')], search=document.getElementById('search'), matches=document.getElementById('matches');
const searchable=items.map(el=>[el,el.textContent.toLowerCase()]);
search.addEventListener('input',()=>{const query=search.value.trim().toLowerCase();let shown=0;for(const [el,content] of searchable){el.hidden=!!query&&!content.includes(query);if(!el.hidden)shown++;}matches.textContent=query?shown+' matching entries':'';});
document.getElementById('expand').addEventListener('click',()=>{for(const el of items)if(el.tagName==='DETAILS'&&!el.hidden)el.open=true;});
document.getElementById('collapse').addEventListener('click',()=>{for(const el of items)if(el.tagName==='DETAILS')el.open=false;});
</script></body></html>`;
}

const dir = process.argv[2];
if (!dir) throw new Error('Usage: node scripts/code-quality-report.mjs <report-directory>');
const errors = [];
function load(path, label, valid) {
  try {
    const data = JSON.parse(readFileSync(join(dir,path),'utf8'));
    if (!valid(data)) throw new Error('Unexpected report format');
    return data;
  } catch (error) {
    errors.push(label+': '+error.message);
    return null;
  }
}
const architecture = load('dependencies.json','dependency-cruiser',d=>Array.isArray(d?.modules)&&Array.isArray(d?.summary?.violations));
const duplication = load('duplication/jscpd-report.json','jscpd',d=>Array.isArray(d?.duplicates)&&!!d?.statistics?.total);
const destination = join(dir,'code-quality-report.html');
writeFileSync(destination, renderReport(architecture,duplication,{commit:process.env.GITHUB_SHA??'unknown',errors}));
console.log('Combined report: '+destination);
if (errors.length) { console.error(errors.join('\n')); process.exitCode=1; }
