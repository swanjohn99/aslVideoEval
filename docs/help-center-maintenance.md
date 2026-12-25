# End-user Help Center maintenance

End-user Help Center articles live in [help-articles/](../help-articles/) as Markdown files, separate from developer documentation in `docs/`.

## When changing user-facing behavior

Whenever a PR changes user-visible behavior, offline/sync messaging, permissions, deadlines, recording restrictions, or workflows:

1. Check affected articles in `help-articles/*.md` and update them in the same PR.
2. Run `npm run help:build` to regenerate `web/help-content.json`.
3. Verify freshness with `npm run help:check`.

## Adding a new article

Create a new `.md` file under `help-articles/` with YAML frontmatter and `##` sections with stable `{#section-id}` anchors:

```markdown
---
id: my-topic
title: My topic title
roles: teacher, student
order: 16
summary: One-sentence plain-language summary.
---

## First section {#first-section}

Write in active voice with short sentences. Put conditions before instructions.
```

- **Roles**: Set `roles` to `teacher`, `student`, or `teacher, student`.
- **No placeholders**: Articles with no section content are omitted automatically by `scripts/build-help.mjs`.
- **Rebuilding**: Run `npm run help:build` to update `web/help-content.json` (no Help Center UI code changes are required).

## Creating contextual links and popup helpers

- **Contextual links**: Link directly to `/help` in a new tab (`target="_blank" rel="noopener"`) using `helpUrl({article, section, role})` from [shared/help-center.js](../shared/help-center.js), e.g., `/help?role=teacher#working-offline--pending-uploads`.
- **Future popup helpers**: Load `/help-content.json` (cached offline by `web/help-offline-sw.js`) and call `findHelpSection(doc, articleId, sectionId)` from [shared/help-center.js](../shared/help-center.js) to reuse exact article section text or HTML without duplicating copy.
