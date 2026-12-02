import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import GithubSlugger from "github-slugger";
import { cache } from "react";

export type WikiHeading = { id: string; text: string; level: number };

export type WikiPageMeta = {
  slug: string;
  title: string;
  description: string;
  category: string;
  order: number;
};

export type WikiPage = WikiPageMeta & {
  body: string;
  headings: WikiHeading[];
};

export type WikiNavSection = {
  title: string;
  pages: WikiPageMeta[];
};

export const CATEGORY_ORDER = [
  "Getting started",
  "Using justcode",
  "Reference",
  "Internals",
];

const CONTENT_DIR = path.join(process.cwd(), "content", "wiki");
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function readMeta(file: string): WikiPageMeta {
  const raw = fs.readFileSync(path.join(CONTENT_DIR, file), "utf8");
  const { data } = matter(raw);
  return {
    slug: file.replace(/\.mdx$/, ""),
    title: String(data.title ?? file.replace(/\.mdx$/, "")),
    description: String(data.description ?? ""),
    category: String(data.category ?? "Reference"),
    order: Number(data.order ?? 999),
  };
}

export const getAllPages = cache((): WikiPageMeta[] => {
  if (!fs.existsSync(CONTENT_DIR)) return [];
  const files = fs
    .readdirSync(CONTENT_DIR)
    .filter((file) => file.endsWith(".mdx"))
    .map(readMeta);

  return files.sort((a, b) => {
    const ca = CATEGORY_ORDER.indexOf(a.category);
    const cb = CATEGORY_ORDER.indexOf(b.category);
    if (ca !== cb) return (ca === -1 ? 99 : ca) - (cb === -1 ? 99 : cb);
    if (a.order !== b.order) return a.order - b.order;
    return a.title.localeCompare(b.title);
  });
});

export const getNavigation = cache((): WikiNavSection[] => {
  const pages = getAllPages();
  const groups = new Map<string, WikiPageMeta[]>();
  for (const page of pages) {
    const list = groups.get(page.category) ?? [];
    list.push(page);
    groups.set(page.category, list);
  }
  const ordered = [...CATEGORY_ORDER, ...groups.keys()].filter(
    (category, index, all) => groups.has(category) && all.indexOf(category) === index,
  );
  return ordered.map((title) => ({ title, pages: groups.get(title) ?? [] }));
});

export const getPage = cache((slug: string): WikiPage | undefined => {
  if (!SLUG_RE.test(slug)) return undefined;
  const file = path.join(CONTENT_DIR, `${slug}.mdx`);
  if (!fs.existsSync(file)) return undefined;
  const raw = fs.readFileSync(file, "utf8");
  const { data, content } = matter(raw);
  const meta: WikiPageMeta = {
    slug,
    title: String(data.title ?? slug),
    description: String(data.description ?? ""),
    category: String(data.category ?? "Reference"),
    order: Number(data.order ?? 999),
  };
  return { ...meta, body: content, headings: extractHeadings(content) };
});

function extractHeadings(body: string): WikiHeading[] {
  const slugger = new GithubSlugger();
  const withoutCode = body.replace(/```[\s\S]*?```/g, "");
  const headings: WikiHeading[] = [];
  for (const line of withoutCode.split("\n")) {
    const match = line.match(/^(#{2,4})\s+(.+?)\s*$/);
    if (!match) continue;
    const text = match[2].replace(/`/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    headings.push({ id: slugger.slug(text), text, level: match[1].length });
  }
  return headings;
}

export function getPager(slug: string): { prev?: WikiPageMeta; next?: WikiPageMeta } {
  const pages = getAllPages();
  const index = pages.findIndex((page) => page.slug === slug);
  if (index === -1) return {};
  return { prev: pages[index - 1], next: pages[index + 1] };
}
