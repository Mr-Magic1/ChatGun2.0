import "highlight.js/styles/github-dark.css";
import { cloneElement, isValidElement, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { CheckIcon, CopyIcon, WrapIcon } from "./Icons.jsx";

function extractText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement(node)) return extractText(node.props?.children);
  return "";
}

function escapeCsvCell(value) {
  const clean = String(value ?? "").replace(/\r?\n/g, " ").trim();
  if (/[",]/.test(clean)) return `"${clean.replace(/"/g, '""')}"`;
  return clean;
}

function CodeBlock({ children }) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  const codeEl = Array.isArray(children)
    ? children.find((child) => isValidElement(child))
    : isValidElement(children)
      ? children
      : null;

  const className = codeEl?.props?.className || "";
  const langMatch = /language-([\w+-]+)/.exec(className);
  const language = langMatch ? langMatch[1] : "text";
  const rawCode = extractText(codeEl ? codeEl.props?.children : children).replace(/\n$/, "");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-950 text-slate-100 shadow-xs">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3 py-1.5 text-[11px] text-slate-300">
        <span className="font-mono uppercase tracking-wide text-slate-400">{language}</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWrap((prev) => !prev)}
            title={wrap ? "Disable line wrap" : "Wrap long lines"}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition cursor-pointer ${
              wrap ? "bg-slate-700 text-white" : "text-slate-300 hover:bg-slate-800 hover:text-white"
            }`}
          >
            <WrapIcon className="h-3 w-3" />
            <span>{wrap ? "Wrapped" : "Wrap"}</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            {copied ? (
              <>
                <CheckIcon className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-300">Copied!</span>
              </>
            ) : (
              <>
                <CopyIcon className="h-3 w-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>
      <pre
        className={`m-0 p-3.5 text-[13px] leading-relaxed ${
          wrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre"
        }`}
      >
        {isValidElement(codeEl)
          ? cloneElement(codeEl, {
              className: `${className} !bg-transparent !p-0 font-mono text-[13px]`,
            })
          : children}
      </pre>
    </div>
  );
}

function MarkdownTable({ children }) {
  const tableRef = useRef(null);
  const [copiedCsv, setCopiedCsv] = useState(false);

  const handleCopyCsv = async () => {
    const table = tableRef.current;
    if (!table) return;
    const rows = Array.from(table.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th, td"))
        .map((cell) => escapeCsvCell(cell.innerText))
        .join(",")
    );
    try {
      await navigator.clipboard.writeText(rows.join("\n"));
      setCopiedCsv(true);
      window.setTimeout(() => setCopiedCsv(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
        <span className="font-medium uppercase tracking-wide">Table</span>
        <button
          type="button"
          onClick={handleCopyCsv}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
        >
          {copiedCsv ? (
            <>
              <CheckIcon className="h-3 w-3 text-emerald-600" />
              <span className="text-emerald-700">Copied CSV</span>
            </>
          ) : (
            <>
              <CopyIcon className="h-3 w-3" />
              <span>Copy CSV</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table ref={tableRef} className="w-full min-w-max border-collapse text-left text-xs">
          {children}
        </table>
      </div>
    </div>
  );
}

const MARKDOWN_COMPONENTS = {
  h1: ({ children }) => (
    <h1 className="mb-3 mt-5 text-lg font-bold tracking-tight text-slate-900 first:mt-0 dark:text-slate-50">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-4 border-b border-slate-200 pb-1 text-base font-semibold text-slate-900 first:mt-0 dark:border-slate-800 dark:text-slate-100">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-3.5 text-sm font-semibold text-slate-900 first:mt-0 dark:text-slate-100">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-slate-700 first:mt-0 dark:text-slate-300">
      {children}
    </h4>
  ),
  p: ({ children }) => <p className="mb-2.5 leading-relaxed last:mb-0">{children}</p>,
  ul: ({ children, className }) => (
    <ul
      className={`mb-2.5 space-y-1 pl-5 last:mb-0 ${
        className?.includes("contains-task-list") ? "list-none pl-1" : "list-disc"
      }`}
    >
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-2.5 list-decimal space-y-1 pl-5 last:mb-0">{children}</ol>
  ),
  li: ({ children, className }) => (
    <li className={`leading-relaxed ${className?.includes("task-list-item") ? "flex items-start gap-2" : ""}`}>
      {children}
    </li>
  ),
  input: ({ type, checked }) =>
    type === "checkbox" ? (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        readOnly
        className="mt-1 h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
      />
    ) : null,
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 rounded-r-lg border-l-3 border-slate-300 bg-slate-50 px-3.5 py-2 text-slate-600 dark:border-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-slate-200 dark:border-slate-800" />,
  a: ({ href, children }) => {
    const safeHref =
      href && /^(https?:\/\/|mailto:|#)/i.test(href.trim()) ? href.trim() : undefined;
    if (!safeHref) return <span>{children}</span>;
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-sky-700 underline decoration-sky-300 underline-offset-2 transition hover:text-sky-900 dark:text-sky-400 dark:decoration-sky-500/50 dark:hover:text-sky-300"
      >
        {children}
      </a>
    );
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children }) => {
    if (className?.includes("hljs") || className?.includes("language-")) {
      return <code className={className}>{children}</code>;
    }
    return (
      <code className="rounded border border-slate-200/70 bg-slate-100 px-1.5 py-0.5 font-mono text-[0.85em] text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
        {children}
      </code>
    );
  },
  table: ({ children }) => <MarkdownTable>{children}</MarkdownTable>,
  thead: ({ children }) => (
    <thead className="bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
      {children}
    </thead>
  ),
  tbody: ({ children }) => (
    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{children}</tbody>
  ),
  tr: ({ children }) => (
    <tr className="transition hover:bg-slate-50/70 dark:hover:bg-slate-800/60">{children}</tr>
  ),
  th: ({ children }) => (
    <th className="border-b border-slate-200 px-3 py-2 font-semibold whitespace-nowrap dark:border-slate-700">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 align-top text-slate-700 dark:text-slate-300">{children}</td>
  ),
};

function linkifyCitations(raw, ragSources) {
  if (!raw || !ragSources?.length) return raw || "";
  // Avoid rewriting inside fenced code blocks
  const segments = raw.split(/(```[\s\S]*?```)/g);
  const findIndex = (name, pageNum, lineStart) => {
    const cleanName = name.trim().toLowerCase();
    return ragSources.findIndex((s) => {
      const fn = String(s.filename || s.name || "").trim().toLowerCase();
      if (!fn || (fn !== cleanName && !fn.endsWith(cleanName) && !cleanName.endsWith(fn))) {
        return false;
      }
      if (lineStart != null && s.line_start != null) {
        return Number(s.line_start) === Number(lineStart);
      }
      if (pageNum != null && s.page != null) {
        return Number(s.page) === Number(pageNum);
      }
      return true;
    });
  };
  const citeRe = /\(([^()\n,]+?),\s*(?:p\.|page|slide|lines?)\s*(\d+)(?:\s*-\s*\d+)?\)/gi;
  return segments
    .map((seg, i) => {
      if (i % 2 === 1) return seg;
      return seg.replace(citeRe, (full, fname, num) => {
        const isLine = /lines?/i.test(full);
        const idx = findIndex(fname, isLine ? null : Number(num), isLine ? Number(num) : null);
        if (idx === -1) return full;
        return `[${full}](#chatgun-cite-${idx})`;
      });
    })
    .join("");
}

export default function MarkdownRenderer({ content, ragSources = [], onCitationClick }) {
  const processed = useMemo(
    () => (onCitationClick && ragSources?.length ? linkifyCitations(content, ragSources) : content || ""),
    [content, ragSources, onCitationClick]
  );

  const components = useMemo(() => {
    if (!onCitationClick || !ragSources?.length) return MARKDOWN_COMPONENTS;
    return {
      ...MARKDOWN_COMPONENTS,
      a: ({ href, children }) => {
        if (href && href.startsWith("#chatgun-cite-")) {
          const idx = Number.parseInt(href.slice("#chatgun-cite-".length), 10);
          const src = ragSources[idx];
          if (src) {
            return (
              <button
                type="button"
                onClick={() => onCitationClick(src)}
                title={`Jump to ${src.filename}${src.page ? `, p. ${src.page}` : ""}`}
                className="mx-0.5 inline-flex items-center rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-800 transition hover:border-sky-300 hover:bg-sky-100 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:hover:bg-sky-500/25 cursor-pointer"
              >
                {children}
              </button>
            );
          }
        }
        return MARKDOWN_COMPONENTS.a({ href, children });
      },
    };
  }, [ragSources, onCitationClick]);

  return (
    <div className="text-sm text-slate-800 dark:text-slate-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={components}
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
}
