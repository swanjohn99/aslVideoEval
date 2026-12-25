// Pure Help Center helpers shared by the build compiler, /help page, and future popup helpers.

export const HELP_ROLES = ['teacher', 'student'];

export function slugifyHeading(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

export function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function safeHref(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    return null;
  }
  return null;
}

export function renderInlineMarkdown(text) {
  const tokens = [];
  const stash = html => {
    const token = `@@HELPTOKEN${tokens.length}@@`;
    tokens.push(html);
    return token;
  };
  let work = String(text || '');
  work = work.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
  work = work.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const safe = safeHref(href);
    const safeLabel = escapeHtml(label);
    if (!safe) return safeLabel;
    const external = safe.startsWith('http://') || safe.startsWith('https://');
    const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return stash(`<a href="${escapeHtml(safe)}"${attrs}>${safeLabel}</a>`);
  });
  work = escapeHtml(work);
  work = work.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  work = work.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return work.replace(/@@HELPTOKEN(\d+)@@/g, (_, index) => tokens[Number(index)]);
}

function flushList(listType, items, htmlParts) {
  if (!listType || !items.length) return;
  const tag = listType === 'ol' ? 'ol' : 'ul';
  htmlParts.push(`<${tag}>${items.map(item => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</${tag}>`);
  items.length = 0;
}

function flushParagraph(lines, htmlParts) {
  if (!lines.length) return;
  htmlParts.push(`<p>${renderInlineMarkdown(lines.join(' '))}</p>`);
  lines.length = 0;
}

export function renderMarkdownBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const htmlParts = [];
  const paragraph = [];
  const listItems = [];
  let listType = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph(paragraph, htmlParts);
      flushList(listType, listItems, htmlParts);
      listType = null;
      continue;
    }
    const subheading = /^###\s+(.+)$/.exec(line);
    if (subheading) {
      flushParagraph(paragraph, htmlParts);
      flushList(listType, listItems, htmlParts);
      listType = null;
      htmlParts.push(`<h3>${renderInlineMarkdown(subheading[1])}</h3>`);
      continue;
    }
    const unordered = /^[-*]\s+(.+)$/.exec(line);
    if (unordered) {
      flushParagraph(paragraph, htmlParts);
      if (listType && listType !== 'ul') flushList(listType, listItems, htmlParts);
      listType = 'ul';
      listItems.push(unordered[1]);
      continue;
    }
    const ordered = /^\d+\.\s+(.+)$/.exec(line);
    if (ordered) {
      flushParagraph(paragraph, htmlParts);
      if (listType && listType !== 'ol') flushList(listType, listItems, htmlParts);
      listType = 'ol';
      listItems.push(ordered[1]);
      continue;
    }
    flushList(listType, listItems, htmlParts);
    listType = null;
    paragraph.push(line);
  }
  flushParagraph(paragraph, htmlParts);
  flushList(listType, listItems, htmlParts);
  return htmlParts.join('\n');
}

function stripMarkdownText(markdown) {
  return String(markdown || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_#>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFrontmatter(source) {
  const normalized = String(source || '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) return {meta: {}, body: normalized};
  const meta = {};
  for (const line of match[1].split('\n')) {
    const entry = /^([a-z0-9_-]+)\s*:\s*(.*)$/i.exec(line.trim());
    if (entry) meta[entry[1].toLowerCase()] = entry[2].trim();
  }
  return {meta, body: match[2]};
}

function parseHeading(rawHeading, usedIds) {
  const explicit = /^(.*?)\s*\{#([a-z0-9-]+)\}\s*$/i.exec(rawHeading.trim());
  const heading = explicit ? explicit[1].trim() : rawHeading.trim();
  const baseId = explicit ? explicit[2].toLowerCase() : slugifyHeading(heading);
  let id = baseId;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return {id, heading};
}

function parseRoles(rawRoles) {
  const list = String(rawRoles || '')
    .split(',')
    .map(role => role.trim().toLowerCase())
    .filter(role => HELP_ROLES.includes(role));
  return list.length ? [...new Set(list)] : [...HELP_ROLES];
}

export function parseMarkdownArticle(markdown, fallbackId = 'article') {
  const {meta, body} = parseFrontmatter(markdown);
  const id = slugifyHeading(meta.id || fallbackId);
  const title = meta.title || id;
  const roles = parseRoles(meta.roles);
  const order = Number.isFinite(Number(meta.order)) ? Number(meta.order) : 999;
  const sections = [];
  const usedIds = new Set();
  const introLines = [];
  let current = null;

  for (const line of body.split('\n')) {
    const h2 = /^##\s+(.+)$/.exec(line.trim());
    if (h2) {
      if (current) sections.push(current);
      const {id: sectionId, heading} = parseHeading(h2[1], usedIds);
      current = {id: sectionId, heading, lines: []};
    } else if (current) {
      current.lines.push(line);
    } else {
      introLines.push(line);
    }
  }
  if (current) sections.push(current);

  const builtSections = [];
  const introMarkdown = introLines.join('\n').trim();
  if (introMarkdown && !sections.length) {
    builtSections.push({
      id: 'overview',
      heading: title,
      summary: stripMarkdownText(introMarkdown).slice(0, 200),
      html: renderMarkdownBlocks(introMarkdown),
      text: stripMarkdownText(introMarkdown)
    });
  }
  for (const section of sections) {
    const sectionMarkdown = section.lines.join('\n').trim();
    if (!sectionMarkdown) continue;
    const text = stripMarkdownText(sectionMarkdown);
    builtSections.push({
      id: section.id,
      heading: section.heading,
      summary: text.slice(0, 200),
      html: renderMarkdownBlocks(sectionMarkdown),
      text
    });
  }

  const summary = meta.summary || stripMarkdownText(introMarkdown).slice(0, 220) || builtSections[0]?.summary || '';
  return {id, title, roles, order, summary, sections: builtSections};
}

export function compileHelpDocument(files) {
  const seen = new Set();
  const articles = [];
  for (const {name, content} of files) {
    const fallbackId = String(name || 'article').replace(/\.md$/i, '');
    const article = parseMarkdownArticle(content, fallbackId);
    if (!article.sections.length) continue;
    if (seen.has(article.id)) throw Error('Duplicate help article id: ' + article.id);
    seen.add(article.id);
    articles.push(article);
  }
  articles.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  return {version: 1, articles};
}

export function normalizeHelpRole(role) {
  const lower = String(role || '').trim().toLowerCase();
  return HELP_ROLES.includes(lower) ? lower : 'all';
}

export function filterHelpArticles(doc, {role = 'all', query = ''} = {}) {
  const activeRole = normalizeHelpRole(role);
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (doc?.articles || []).filter(article => {
    if (activeRole !== 'all' && !article.roles.includes(activeRole)) return false;
    if (!terms.length) return true;
    const haystack = [
      article.title,
      article.summary,
      ...article.sections.flatMap(section => [section.heading, section.text])
    ].join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
}

export function findHelpSection(doc, articleId, sectionId = '') {
  const article = (doc?.articles || []).find(item => item.id === articleId) || null;
  if (!article) return {article: null, section: null};
  if (!sectionId) return {article, section: article.sections[0] || null};
  const section = article.sections.find(item => item.id === sectionId) || null;
  return {article, section};
}

export function helpUrl({article = '', section = '', role = ''} = {}) {
  const normalizedRole = normalizeHelpRole(role);
  const query = normalizedRole !== 'all' ? '?role=' + encodeURIComponent(normalizedRole) : '';
  const cleanArticle = article ? slugifyHeading(article) : '';
  const cleanSection = section ? slugifyHeading(section) : '';
  const hash = cleanArticle
    ? '#' + cleanArticle + (cleanSection ? '--' + cleanSection : '')
    : '';
  return '/help' + query + hash;
}

export function parseHelpLocation(search = '', hash = '') {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const role = normalizeHelpRole(params.get('role'));
  const cleanHash = String(hash || '').replace(/^#/, '').trim();
  if (!cleanHash) return {role, articleId: '', sectionId: ''};
  const parts = cleanHash.split('--');
  return {
    role,
    articleId: slugifyHeading(parts[0]),
    sectionId: parts.length > 1 ? slugifyHeading(parts.slice(1).join('--')) : ''
  };
}
