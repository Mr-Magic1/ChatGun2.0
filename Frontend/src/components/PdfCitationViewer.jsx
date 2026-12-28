import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { fetchFileArrayBuffer, getErrorMessage } from "../utils/axios.jsx";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

function extractTokens(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3)
  );
}

function computeHighlightBoxes(textItems, viewport, highlightText) {
  const rawExcerpt = String(highlightText || "").trim();
  if (!rawExcerpt || !textItems?.length) return [];

  const targetTokens = extractTokens(rawExcerpt);
  const compactExcerpt = rawExcerpt.toLowerCase().replace(/\s+/g, " ").slice(0, 120);
  if (!targetTokens.size && !compactExcerpt) return [];

  // Score each PDF text item for overlap with the cited excerpt
  const matched = textItems.map((item) => {
    const str = String(item.str || "").trim();
    if (!str) return false;
    const lower = str.toLowerCase();
    if (lower.length >= 8 && compactExcerpt.includes(lower)) return true;
    const itemTokens = extractTokens(lower);
    if (!itemTokens.size) return false;
    let hits = 0;
    for (const tok of itemTokens) {
      if (targetTokens.has(tok)) hits += 1;
    }
    return hits >= Math.min(2, itemTokens.size) || (itemTokens.size === 1 && hits === 1 && [...itemTokens][0].length >= 5);
  });

  // Require at least a local cluster when excerpt has multiple words so stray words aren't highlighted
  const boxes = [];
  const scale = viewport.scale || 1;
  for (let i = 0; i < textItems.length; i += 1) {
    if (!matched[i]) continue;
    const hasNeighbor =
      matched[i - 1] || matched[i + 1] || matched[i - 2] || matched[i + 2];
    const item = textItems[i];
    if (targetTokens.size >= 4 && !hasNeighbor && String(item.str || "").trim().length < 18) {
      continue;
    }
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(tx[3]) || 12;
    const width = Math.max(8, (item.width || 0) * scale);
    boxes.push({
      key: i,
      left: tx[4],
      top: tx[5] - fontHeight,
      width,
      height: fontHeight * 1.2,
    });
  }
  return boxes.slice(0, 120);
}

export default function PdfCitationViewer({
  fileId,
  initialPage = 1,
  highlightText = "",
  charStart = null,
  charEnd = null,
  compact = false,
}) {
  const [pdfDoc, setPdfDoc] = useState(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(Math.max(1, Number(initialPage) || 1));
  const [scale, setScale] = useState(compact ? 1.0 : 1.2);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [highlights, setHighlights] = useState([]);

  const canvasRef = useRef(null);
  const firstHighlightRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let loadedDoc = null;
    fetchFileArrayBuffer(fileId)
      .then((buf) => pdfjsLib.getDocument({ data: buf }).promise)
      .then((doc) => {
        if (cancelled) {
          doc.destroy?.();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setPageNum(Math.min(Math.max(1, Number(initialPage) || 1), doc.numPages));
        setError("");
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not render PDF."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      loadedDoc?.destroy?.();
    };
  }, [fileId, initialPage]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return undefined;
    let cancelled = false;
    let renderTask = null;

    pdfDoc
      .getPage(pageNum)
      .then(async (page) => {
        if (cancelled || !canvasRef.current) return;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        setCanvasSize({
          width: Math.floor(viewport.width),
          height: Math.floor(viewport.height),
        });

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
        if (cancelled) return;

        // Only highlight on the cited page
        if (highlightText && pageNum === Math.max(1, Number(initialPage) || 1)) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const boxes = computeHighlightBoxes(textContent.items, viewport, highlightText);
          setHighlights(boxes);
          if (boxes.length) {
            window.requestAnimationFrame(() => {
              firstHighlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
            });
          }
        } else {
          setHighlights([]);
        }
      })
      .catch((err) => {
        if (err?.name === "RenderingCancelledException" || cancelled) return;
        setError(err?.message || "Failed to render PDF page.");
      });

    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
  }, [pdfDoc, pageNum, scale, highlightText, initialPage]);

  if (loading) {
    return (
      <div className="flex h-full min-h-64 w-full flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-slate-900 dark:border-slate-600 dark:border-t-slate-100" />
        <span>Loading PDF with PDF.js...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
        {error}
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={pageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
            className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800 cursor-pointer"
          >
            Prev
          </button>
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
            Page
            <input
              type="number"
              min={1}
              max={numPages || 1}
              value={pageNum}
              onChange={(e) => {
                const next = Number.parseInt(e.target.value, 10);
                if (Number.isFinite(next) && next >= 1 && next <= numPages) {
                  setPageNum(next);
                }
              }}
              className="w-12 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-center text-[11px] dark:border-slate-700 dark:bg-slate-800"
            />
            / {numPages}
          </span>
          <button
            type="button"
            disabled={pageNum >= numPages}
            onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
            className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800 cursor-pointer"
          >
            Next
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))}
            className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 cursor-pointer"
          >
            −
          </button>
          <span className="w-10 text-center text-[11px] font-medium text-slate-600 dark:text-slate-300">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(2.2, +(s + 0.15).toFixed(2)))}
            className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 cursor-pointer"
          >
            +
          </button>
        </div>
      </div>

      {/* Cited excerpt banner */}
      {highlightText && pageNum === Math.max(1, Number(initialPage) || 1) && (
        <div className="border-b border-amber-200 bg-amber-50/80 px-3 py-1.5 text-[11px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <span className="font-semibold">
            Cited (p. {pageNum}
            {charStart != null && charEnd != null ? `, chars ${charStart}-${charEnd}` : ""}):
          </span>{" "}
          <span className="line-clamp-2 opacity-90">{highlightText}</span>
          {highlights.length > 0 && (
            <span className="ml-1.5 rounded bg-amber-200/80 px-1 py-0.5 text-[10px] font-semibold dark:bg-amber-500/30">
              {highlights.length} highlighted span{highlights.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
      )}

      {/* Canvas + Highlight Overlay */}
      <div className="flex-1 overflow-auto bg-slate-200/70 p-4 dark:bg-slate-950">
        <div
          className="relative mx-auto bg-white shadow-md"
          style={{ width: canvasSize.width || "auto", height: canvasSize.height || "auto" }}
        >
          <canvas ref={canvasRef} className="block" />
          {highlights.map((box, idx) => (
            <div
              key={box.key}
              ref={idx === 0 ? firstHighlightRef : undefined}
              style={{
                left: `${box.left}px`,
                top: `${box.top}px`,
                width: `${box.width}px`,
                height: `${box.height}px`,
              }}
              className="pointer-events-none absolute rounded-[2px] bg-amber-300/45 ring-1 ring-amber-400/70"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
