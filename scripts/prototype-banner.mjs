export function prototypeBanner(html, commit, timestamp) {
  if (!/^[a-f0-9]{40}$/.test(commit) || new Date(timestamp).toISOString() !== timestamp)
    throw Error('Prototype banner requires the exact source SHA and UTC timestamp.');
  const attrs = ` data-prototype-build="1" data-prototype-commit="${commit}" data-prototype-deployed="${timestamp}"`;
  const style = '<style data-prototype-indicator>body[data-prototype-build] .account-menu>summary{background:#ffdf75;border-color:#b77920;color:#171717}body[data-prototype-build] .account-menu>summary:hover{background:#f7d052}</style>';
  return html.replace(/<body\b([^>]*)>/i, (_, existing) => `<body${existing}${attrs}>\n${style}`);
}
