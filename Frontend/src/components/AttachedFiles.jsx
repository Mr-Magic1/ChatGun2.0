export default function AttachedFiles({ files, disabled, onDetach, onOpenLibrary }) {
  return (
    <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-1.5">
      {files.map((file) => (
        <span
          key={file.file_id}
          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-1 pl-3 pr-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          {file.display_name}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onDetach(file.file_id)}
            aria-label={`Remove ${file.display_name} from this chat`}
            className="cursor-pointer rounded-full px-1.5 hover:bg-slate-200 disabled:opacity-40 dark:hover:bg-slate-700"
          >
            ×
          </button>
        </span>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={onOpenLibrary}
        className="cursor-pointer rounded-full border border-dashed border-slate-300 px-3 py-1 text-xs text-slate-600 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        + Add from library
      </button>
    </div>
  );
}
