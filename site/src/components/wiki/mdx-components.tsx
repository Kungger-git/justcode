import Link from "next/link";
import type { MDXComponents } from "mdx/types";
import { Pre } from "./Pre";

export function Callout({
  type = "note",
  title,
  children,
}: {
  type?: "note" | "tip" | "warn" | "danger";
  title?: string;
  children: React.ReactNode;
}) {
  const styles = {
    note: "border-accent/40 bg-accent/5",
    tip: "border-ok/40 bg-ok/5",
    warn: "border-warn/40 bg-warn/5",
    danger: "border-err/40 bg-err/5",
  } as const;
  const labels = { note: "Note", tip: "Tip", warn: "Warning", danger: "Danger" } as const;

  return (
    <div className={`my-5 rounded-lg border-l-2 px-4 py-3 ${styles[type]}`}>
      <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.14em] text-dim">
        {title ?? labels[type]}
      </p>
      <div className="text-sm leading-relaxed text-dim [&>p]:my-1 [&_code]:text-fg">{children}</div>
    </div>
  );
}

export function KeyCap({ children }: { children: React.ReactNode }) {
  return <kbd className="keycap mx-0.5">{children}</kbd>;
}

export function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="mx-0.5 inline-flex items-center rounded-full border border-line bg-panel px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-dim">
      {children}
    </span>
  );
}

export function Steps({ children }: { children: React.ReactNode }) {
  return (
    <div className="my-5 space-y-3 border-l border-line pl-4 [&>h3]:mt-0 [&>h3]:text-sm">
      {children}
    </div>
  );
}

export const mdxComponents: MDXComponents = {
  a: ({ href, children, ...props }) => {
    const external = href?.startsWith("http");
    return (
      <a
        href={href}
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
        {...props}
      >
        {children}
      </a>
    );
  },
  pre: Pre,
  Callout,
  KeyCap,
  Badge,
  Steps,
  table: ({ children, ...props }) => (
    <div className="my-4 overflow-x-auto">
      <table {...props}>{children}</table>
    </div>
  ),
  img: ({ src, alt, ...props }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt ?? ""} loading="lazy" {...props} />
  ),
};

export function WikiLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href}>{children}</Link>;
}
