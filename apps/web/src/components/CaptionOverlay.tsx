"use client";

import type { CaptionCorrection, CaptionCue, CaptionWord } from "@bolcut/shared";
import { useEffect, useRef, useState } from "react";

export function CaptionOverlay({ cue, onPause, onSave, onEditingChange, disabled = false }: {
  cue: CaptionCue | undefined;
  onPause: () => void;
  onSave: (correction: CaptionCorrection) => Promise<void>;
  disabled?: boolean;
  onEditingChange: (editing: boolean) => void;
}) {
  const [editing, setEditing] = useState<CaptionWord | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wordButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterClose = useRef<string | null>(null);
  useEffect(() => {
    if (!editing && focusAfterClose.current) {
      wordButtons.current.get(focusAfterClose.current)?.focus();
      focusAfterClose.current = null;
    }
  }, [editing]);
  if (!cue && !editing) return null;

  async function save() {
    if (!editing || saving || disabled) return;
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 120 || /[\r\n]/.test(trimmed)) {
      setError("Enter 1 to 120 characters on one line.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({ segmentIndex: editing.segmentIndex, wordIndex: editing.wordIndex, sourceStartMs: editing.sourceStartMs, sourceEndMs: editing.sourceEndMs, originalText: editing.originalText, text: trimmed });
      setEditing(null);
      onEditingChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save this caption.");
    } finally { setSaving(false); }
  }

  return (
    <div className="absolute inset-x-2 bottom-5 z-10 flex flex-col items-center gap-2" onClick={(event) => event.stopPropagation()}>
      {editing ? (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="w-full max-w-sm rounded-xl border border-white/30 bg-[#191522]/95 p-3 text-white shadow-xl backdrop-blur-md">
          <label htmlFor="caption-word-edit" className="block text-xs font-semibold">Correct caption word</label>
          <p className="mt-1 text-[11px] text-white/70">Saved for this project and applied to the subtitle download.</p>
          <input id="caption-word-edit" autoFocus value={text} maxLength={120} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && !saving) { setEditing(null); onEditingChange(false); } }} className="mt-2 w-full rounded-lg border border-white/25 bg-white px-3 py-2 text-sm text-[#24232B] outline-none focus:ring-2 focus:ring-[#bbaaf5]" />
          {error && <p role="alert" className="mt-2 text-xs text-red-200">{error}</p>}
          <div className="mt-3 flex justify-end gap-2"><button type="button" disabled={saving} onClick={() => { setEditing(null); onEditingChange(false); }} className="rounded-md px-3 py-1.5 text-xs text-white/80 hover:bg-white/10">Cancel</button><button type="submit" disabled={saving || disabled} className="rounded-md bg-[#8068d8] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{saving ? "Saving…" : "Save word"}</button></div>
        </form>
      ) : cue && (
        <div aria-label="Caption words, select one to correct it" className="max-w-[95%] rounded-lg bg-black/75 px-3 py-1.5 text-center text-sm font-semibold leading-relaxed text-white shadow-lg backdrop-blur-sm sm:text-base">
          {cue.words.map((word) => { const key = `${word.segmentIndex}-${word.wordIndex}`; return <button key={key} ref={(element) => { if (element) wordButtons.current.set(key, element); else wordButtons.current.delete(key); }} type="button" disabled={disabled} onClick={() => { onPause(); setText(word.text); setError(null); focusAfterClose.current = key; setEditing(word); onEditingChange(true); }} aria-label={`Correct caption word ${word.text}`} className="rounded px-0.5 hover:bg-white/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">{word.text}</button>; })}
        </div>
      )}
    </div>
  );
}
