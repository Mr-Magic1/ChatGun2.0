import { useState } from "react";
import { getErrorMessage } from "../utils/axios.jsx";

export default function LibraryPicker({ files, attached, onAttach, onClose }) {
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const attachedIds = new Set(attached.map((f) => f.file_id));
  const pdfs = files.filter(
    (f) =>
      f.source === "uploaded" &&
      f.file_type === "pdf" &&
      f.display_name.toLowerCase().includes(search.toLowerCase())
  );

  const toggle = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      await onAttach(selected);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, "Could not add the files"));
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="PDF library"
        className="flex max-h-[80vh] w-full max-w-md flex-col gap-3 rounded-2xl bg-white p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold">Add PDFs to this chat</h2>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search your PDFs..."
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
        />
        {error && <p className="text-xs text-rose-700">{error}</p>}
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {pdfs.map((f) => (
            <li key={f.file_id}>
              <label className="flex cursor-pointer items-center gap-2 py-1.5 text-sm">
                <input
                  type="checkbox"
                  disabled={attachedIds.has(f.file_id)}
                  checked={attachedIds.has(f.file_id) || selected.includes(f.file_id)}
                  onChange={() => toggle(f.file_id)}
                />
                <span className="truncate">{f.display_name}</span>
              </label>
            </li>
          ))}
          {!pdfs.length && <li className="text-xs text-slate-500">No PDFs found.</li>}
        </ul>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs">
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!selected.length || saving}
            className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 text-xs text-white disabled:opacity-40"
          >
            {saving ? "Adding..." : `Add ${selected.length || ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}
