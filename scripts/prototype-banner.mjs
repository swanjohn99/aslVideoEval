export function prototypeBanner(html, commit, timestamp) {
  if (!/^[a-f0-9]{40}$/.test(commit) || new Date(timestamp).toISOString() !== timestamp)
    throw Error('Prototype banner requires the exact source SHA and UTC timestamp.');
  return html.replace(/<body\b[^>]*>/i, '$&\n<aside data-prototype-banner aria-label="Prototype environment" style="position:sticky;top:0;z-index:99999;padding:12px;background:#ffdf75;color:#171717;font:600 16px/1.5 system-ui;text-align:center">PROTOTYPE — Experimental site · Commit ' + commit + ' · Deployed ' + timestamp + '</aside>');
}
