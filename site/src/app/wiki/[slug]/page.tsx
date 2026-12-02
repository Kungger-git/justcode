import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { MDXRemote } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypePrettyCode from "rehype-pretty-code";
import { getAllPages, getNavigation, getPage, getPager } from "@/lib/wiki";
import { mdxComponents } from "@/components/wiki/mdx-components";
import { MobileWikiNav, Sidebar } from "@/components/wiki/Sidebar";
import { Toc } from "@/components/wiki/Toc";
import { Pager } from "@/components/wiki/Pager";
import { prettyCodeTheme } from "@/lib/pretty-code-theme";
import { CopyMarkdown } from "@/components/wiki/CopyMarkdown";
import { site } from "@/lib/site";

type Params = { slug: string };

export function generateStaticParams() {
  return getAllPages().map((page) => ({ slug: page.slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const page = getPage(slug);
  if (!page) return {};
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: `/wiki/${page.slug}/` },
    openGraph: {
      title: `${page.title} · justcode wiki`,
      description: page.description,
      url: `/wiki/${page.slug}/`,
    },
  };
}

export default async function WikiSlugPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const page = getPage(slug);
  if (!page) notFound();

  const sections = getNavigation();
  const { prev, next } = getPager(slug);
  const editUrl = `${site.repo}/edit/${site.repoBranch}/site/content/wiki/${page.slug}.mdx`;

  return (
    <div className="container-page py-8 sm:py-10">
      <MobileWikiNav sections={sections} />

      <div className="grid gap-10 lg:grid-cols-[210px_minmax(0,1fr)] xl:grid-cols-[210px_minmax(0,1fr)_190px]">
        <Sidebar sections={sections} />

        <article data-pagefind-body>
          <nav aria-label="Breadcrumb" className="font-mono text-[10px] text-dim" data-pagefind-ignore>
            <Link href="/wiki/" className="transition hover:text-fg">
              Wiki
            </Link>
            <span className="mx-1.5">/</span>
            <span>{page.category}</span>
          </nav>

          <h1 className="mt-3 font-mono text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
            {page.title}
          </h1>
          {page.description && (
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-dim sm:text-base">
              {page.description}
            </p>
          )}

          <div className="prose-wiki mt-8">
            <MDXRemote
              source={page.body}
              components={mdxComponents}
              options={{
                mdxOptions: {
                  remarkPlugins: [remarkGfm],
                  rehypePlugins: [
                    rehypeSlug,
                    [
                      rehypeAutolinkHeadings,
                      {
                        behavior: "wrap",
                        properties: { className: ["heading-anchor"] },
                      },
                    ],
                    [
                      rehypePrettyCode,
                      { theme: prettyCodeTheme, keepBackground: false },
                    ],
                  ],
                },
              }}
            />
          </div>

          <div
            className="mt-10 flex flex-col gap-2 border-t border-line pt-4 font-mono text-[11px] text-dim sm:flex-row sm:items-center sm:justify-between"
            data-pagefind-ignore
          >
            <div className="flex flex-wrap items-center gap-4">
              <a href={editUrl} target="_blank" rel="noreferrer" className="transition hover:text-fg">
                Edit this page on GitHub →
              </a>
              <CopyMarkdown title={page.title} body={page.body} />
            </div>
            <span>{page.category}</span>
          </div>

          <div data-pagefind-ignore>
            <Pager prev={prev} next={next} />
          </div>
        </article>

        <Toc headings={page.headings} />
      </div>
    </div>
  );
}
