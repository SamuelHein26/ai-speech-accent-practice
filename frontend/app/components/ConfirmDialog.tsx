"use client";

import { useEffect, useId, useRef } from "react";

export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "primary",
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        if (!loading) onCancel();
      }}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="m-auto w-11/12 max-w-md rounded-2xl border border-ui-border bg-ui-surface p-6 text-ui-text shadow-xl backdrop:bg-black/50"
    >
      <h2 id={titleId} className="text-lg font-semibold text-ui-text">
        {title}
      </h2>
      <p id={descId} className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ui-muted">
        {description}
      </p>
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button
          type="button"
          disabled={loading}
          onClick={onCancel}
          className="cursor-pointer rounded-xl border border-ui-border px-4 py-2.5 text-sm font-semibold text-ui-text transition hover:bg-brand-sage/10 disabled:opacity-50"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={onConfirm}
          className={
            tone === "danger"
              ? "cursor-pointer rounded-xl bg-brand-secondary px-4 py-2.5 text-sm font-semibold text-ui-on-brand transition hover:opacity-90 disabled:opacity-50"
              : "button-primary py-2.5"
          }
        >
          {loading ? "Please wait…" : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
