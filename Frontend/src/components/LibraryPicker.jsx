import { useState } from "react";
import { getErrorMessage } from "../utils/axios.jsx";
import SearchInput from "./ui/SearchInput.jsx";

export default function LibraryPicker({ files, attached, onAttach, onClose }) {
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const attachedIds = new Set(attached.map((f) => f.file_id));
  const libraryFiles = files.filter(
    (f) =>
      f.source === "uploaded" &&
      (f.display_name || f.filename || "").toLowerCase().includes(search.toLowerCase())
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Uploaded file library"
        className="flex max-h-[80vh] w-full max-w-md flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Add files to this chat
        </h2>
        <SearchInput value={search} onChange={setSearch} placeholder="Search uploaded files..." />
        {error && <p className="text-xs text-rose-700 dark:text-rose-400">{error}</p>}
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {libraryFiles.map((f) => (
            <li key={f.file_id}>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-slate-800 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800">
                <input
                  type="checkbox"
                  disabled={attachedIds.has(f.file_id)}
                  checked={attachedIds.has(f.file_id) || selected.includes(f.file_id)}
                  onChange={() => toggle(f.file_id)}
                  className="accent-slate-900 dark:accent-slate-100"
                />
                <span className="truncate">{f.display_name || f.filename}</span>
                <span className="ml-auto shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  {f.file_type}
                </span>
              </label>
            </li>
          ))}
          {!libraryFiles.length && (
            <li className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No uploaded files found.
            </li>
          )}
        </ul>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!selected.length || saving}
            className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
          >
            {saving ? "Adding..." : `Add ${selected.length || ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}
