"use client";

import { useEffect, useRef, useState } from "react";
import { fetchCutAudition } from "@/lib/api";

interface Props {
  projectId: string;
  revision: number;
  startMs: number;
  endMs: number;
  onClose: () => void;
}

export function CutAudition({ projectId, revision, startMs, endMs, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const controller = new AbortController();
    let url = "";
    void fetchCutAudition(projectId, revision, startMs, endMs, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Preview unavailable.");
    });
    return () => {
      controller.abort();
      element.close();
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, revision, startMs, endMs]);

  return <dialog ref={dialog} aria-labelledby="audition-title" onCancel={(event) => { event.preventDefault(); onClose(); }}
    className="m-auto w-[min(92vw,680px)] rounded-xl border border-white/20 bg-[#201d28] p-4 text-white shadow-2xl backdrop:bg-black/65 backdrop:backdrop-blur-sm">
    <div className="mb-3 flex items-center justify-between gap-3">
      <h3 id="audition-title" className="text-sm font-semibold">Preview this cut</h3>
      <button type="button" autoFocus onClick={onClose} className="rounded-lg bg-white/10 px-3 py-2 text-xs">Back to review</button>
    </div>
    {src ? <video controls autoPlay playsInline src={src} aria-label="Edited join preview" className="max-h-[65vh] w-full rounded-lg bg-black" />
      : <p role="status" className="py-8 text-center text-sm">{error || "Rendering the join…"}</p>}
    <p className="mt-3 text-xs text-white/80">{(startMs / 1000).toFixed(3)}s – {(endMs / 1000).toFixed(3)}s removed in this preview.</p>
  </dialog>;
}
