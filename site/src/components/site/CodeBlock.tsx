import { CopyButton } from "./CopyButton";

export function CodeBlock({
  code,
  title,
  lang,
  className = "",
}: {
  code: string;
  title?: string;
  lang?: string;
  className?: string;
}) {
  return (
    <div className={`relative overflow-hidden rounded-lg border border-line bg-[#0d131c] ${className}`}>
      {title && (
        <div className="flex items-center justify-between gap-3 border-b border-line bg-panel/70 px-3 py-1.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-dim">{title}</span>
          {lang && <span className="font-mono text-[10px] text-dim/70">{lang}</span>}
        </div>
      )}
      <div className="absolute right-2 top-2 z-10">
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto p-4 pt-10 font-mono text-[12px] leading-[1.7] text-fg">
        <code>{code}</code>
      </pre>
    </div>
  );
}
