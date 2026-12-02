# justcode site

The marketing site and wiki for [justcode](https://github.com/Kungger-git/justcode).

- Next.js App Router, static export (`out/`)
- Tailwind CSS v4
- MDX wiki in `content/wiki/`, indexed by Pagefind at build time
- Scripted browser recreation of the TUI — no model calls, no API keys

## Develop

```bash
npm install
npm run dev
```

The Pagefind search index only exists after a production build. In `npm run dev`, the search
dialog shows a message instead of results.

## Build

```bash
npm run build
```

This runs `next build` and then `pagefind --site out`. Preview the static output with:

```bash
npm start
```

## Wiki

One MDX file per page in `content/wiki/`. Front matter:

```yaml
---
title: "Installation"
description: "One-line summary used for cards, metadata, and search."
category: "Getting started"
order: 2
---
```

Categories are ordered in `src/lib/wiki.ts`. Add the file and the routes, sidebar, sitemap, and
`llms.txt` update automatically at build time.

## Deploy

The project is configured for Vercel with `vercel.json`. It is a static export served from `out/`,
with the framework preset set to `null` (Other), not Next.js — the Next.js preset expects
`.next/routes-manifest.json`, which a static export does not produce.

```bash
vercel deploy --prod
```

Set `NEXT_PUBLIC_SITE_URL` at build time if the production domain changes; it is used for
canonical URLs, Open Graph metadata, the sitemap, and `llms.txt`.
