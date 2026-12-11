import { randomUUID } from "node:crypto";
import { copyFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  ExecutableEditOperation,
  TimelineSegment,
  VideoMetadata,
} from "@bolcut/shared";
import { getBinaryCommand } from "./binaries.js";
import { probeVideo } from "./probe.js";
import { spawnProcess } from "./runner.js";
import {
  composeTimelineMap,
  createInitialTimelineMap,
  durationSecToMs,
  EditValidationError,
  getAspectDimensions,
  msToSecondsString,
  validateOperationAgainstMetadata,
  validateOperationsSequence,
} from "./timeline.js";

export interface ApplyEditsResult {
  outputPath: string;
  metadata: VideoMetadata;
  timelineMap: TimelineSegment[];
}

export interface TimeRangeMs {
  startMs: number;
  endMs: number;
}

export type RenderPurpose = "preview" | "export";

export type ProgressCallback = (progressPct: number, stage: string) => void;

export interface EditExecutionOptions {
  purpose?: RenderPurpose;
  signal?: AbortSignal;
  onProgress?: ProgressCallback;
  timeoutMs?: number;
}

function buildPreviewScaleFilter(meta: VideoMetadata): string {
  if (meta.height > 480 && meta.durationSec > 45) {
    return "scale=-2:480,setsar=1";
  }
  return "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
}

function resolveEncodeSettings(
  purpose: RenderPurpose,
): { preset: "ultrafast" | "superfast" | "veryfast" | "fast"; crf: string } {
  return purpose === "export"
    ? { preset: "fast", crf: "20" }
    : { preset: "ultrafast", crf: "24" };
}

function parseProgressMicroseconds(line: string): number | null {
  const match = line.match(/^out_time_(?:us|ms)=(\d+)/);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

async function runFfmpegWithProgress(
  args: readonly string[],
  expectedOutputMs: number,
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    stage: string;
    onProgress?: ProgressCallback;
    minPct?: number;
    maxPct?: number;
    cwd?: string;
  },
): Promise<void> {
  const ffmpegCmd = getBinaryCommand("ffmpeg");
  const minPct = options.minPct ?? 2;
  const maxPct = options.maxPct ?? 98;
  const targetUs = Math.max(100_000, expectedOutputMs * 1000);
  let lastReportedPct = -1;
  let lastReportedAt = 0;

  const emit = (pct: number) => {
    if (!options.onProgress) return;
    const bounded = Math.max(minPct, Math.min(maxPct, Math.round(pct)));
    const now = Date.now();
    if (bounded > lastReportedPct && (bounded - lastReportedPct >= 2 || now - lastReportedAt >= 400)) {
      lastReportedPct = bounded;
      lastReportedAt = now;
      options.onProgress(bounded, options.stage);
    }
  };

  if (options.onProgress) {
    options.onProgress(minPct, options.stage);
  }

  await spawnProcess(
    ffmpegCmd,
    ["-hide_banner", "-nostats", "-progress", "pipe:1", ...args],
    {
      timeoutMs: options.timeoutMs ?? 240_000,
      signal: options.signal,
      cwd: options.cwd,
      onStdoutLine: (line) => {
        if (!options.onProgress) return;
        const outUs = parseProgressMicroseconds(line);
        if (outUs !== null) {
          const ratio = Math.min(1, outUs / targetUs);
          emit(minPct + ratio * (maxPct - minPct));
        } else if (line === "progress=end") {
          options.onProgress(maxPct, options.stage);
        }
      },
    },
  );
}

async function moveAtomically(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EXDEV") {
      await copyFile(src, dest);
      await unlink(src);
      return;
    }
    throw err;
  }
}

function buildEncodeArgs(
  hasAudio: boolean,
  preset: "ultrafast" | "superfast" | "veryfast" | "fast" = "ultrafast",
  crf = "24",
): string[] {
  const args = [
    "-c:v",
    "libx264",
    "-preset",
    preset,
    "-crf",
    crf,
    "-threads",
    "0",
    "-pix_fmt",
    "yuv420p",
  ];

  if (hasAudio) {
    args.push("-c:a", "aac", "-b:a", preset === "fast" ? "192k" : "128k");
  } else {
    args.push("-an");
  }

  args.push("-movflags", "+faststart");
  return args;
}

function buildAspectFilter(
  op: Extract<ExecutableEditOperation, { type: "set_aspect_ratio" }>,
): string {
  const { width, height } = getAspectDimensions(op.aspectRatio);
  return op.framing === "pad"
    ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`
    : `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
}

function buildCombinedAudioFilters(
  ops: readonly ExecutableEditOperation[],
): string | null {
  const filters: string[] = [];
  const nrMap = { light: 8, medium: 14, strong: 22 } as const;

  for (const op of ops) {
    if (op.type === "reduce_noise") {
      filters.push(`highpass=f=80,afftdn=nr=${nrMap[op.strength]}:nf=-25`);
    } else if (op.type === "normalize_audio") {
      filters.push(`loudnorm=I=${op.targetLufs}:TP=-1.5:LRA=11`);
    }
  }
  return filters.length > 0 ? filters.join(",") : null;
}

function buildConcatArgs(
  inputPath: string,
  outputPath: string,
  segments: readonly TimeRangeMs[],
  hasAudio: boolean,
  inputMeta: VideoMetadata,
  options: {
    videoFilter?: string | null;
    audioFilter?: string | null;
    purpose?: RenderPurpose;
    seekEachSegment?: boolean;
  } = {},
): string[] {
  const purpose = options.purpose ?? "preview";
  const baseScale =
    purpose === "preview"
      ? buildPreviewScaleFilter(inputMeta)
      : "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
  const vfTail = options.videoFilter || baseScale;
  const afTail = options.audioFilter || null;
  const { preset, crf } = resolveEncodeSettings(purpose);

  if (segments.length === 1) {
    const seg = segments[0]!;
    const args = [
      "-y",
      "-ss",
      msToSecondsString(seg.startMs),
      "-to",
      msToSecondsString(seg.endMs),
      "-i",
      inputPath,
      "-vf",
      vfTail,
    ];
    if (hasAudio && afTail) {
      args.push("-af", afTail);
    }
    args.push(...buildEncodeArgs(hasAudio, preset, crf), outputPath);
    return args;
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  segments.forEach((seg, idx) => {
    const input = options.seekEachSegment ? idx : 0;
    const offset = options.seekEachSegment ? seg.startMs : 0;
    const startSec = msToSecondsString(seg.startMs - offset);
    const endSec = msToSecondsString(seg.endMs - offset);
    filterParts.push(
      `[${input}:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,${baseScale}[v${idx}]`,
    );
    if (hasAudio) {
      // Non-overlapping microfades soften cut joins without changing timeline length.
      const fadeMs = Math.min(5, Math.floor((seg.endMs - seg.startMs) / 4));
      const fadeIn = idx > 0 && fadeMs > 0 ? `,afade=t=in:st=0:d=${msToSecondsString(fadeMs)}` : "";
      const fadeOut = idx < segments.length - 1 && fadeMs > 0
        ? `,afade=t=out:st=${msToSecondsString(seg.endMs - seg.startMs - fadeMs)}:d=${msToSecondsString(fadeMs)}` : "";
      filterParts.push(
        `[${input}:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS${fadeIn}${fadeOut}[a${idx}]`,
      );
      concatInputs.push(`[v${idx}][a${idx}]`);
    } else {
      concatInputs.push(`[v${idx}]`);
    }
  });

  const audioCount = hasAudio ? 1 : 0;
  const concatOut = hasAudio ? "[vcat][acat]" : "[vcat]";
  filterParts.push(
    `${concatInputs.join("")}concat=n=${segments.length}:v=1:a=${audioCount}${concatOut}`,
  );

  let videoMap = "[vcat]";
  if (options.videoFilter) {
    filterParts.push(`[vcat]${options.videoFilter}[vfinal]`);
    videoMap = "[vfinal]";
  }

  let audioMap = "[acat]";
  if (hasAudio && afTail) {
    filterParts.push(`[acat]${afTail}[afinal]`);
    audioMap = "[afinal]";
  }

  const args = [
    "-y",
    ...(options.seekEachSegment
      ? segments.flatMap((seg) => ["-ss", msToSecondsString(seg.startMs), "-t", msToSecondsString(seg.endMs - seg.startMs), "-i", inputPath])
      : ["-i", inputPath]),
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    videoMap,
  ];
  if (hasAudio) {
    args.push("-map", audioMap);
  }
  args.push(...buildEncodeArgs(hasAudio, preset, crf), outputPath);
  return args;
}

/** Render the join with the same trim and fade filters used for the approved edit. */
export async function renderCutAudition(input: string, output: string, metadata: VideoMetadata, cut: TimeRangeMs, signal: AbortSignal) {
  const duration = durationSecToMs(metadata.durationSec);
  const segments = [
    { startMs: Math.max(0, cut.startMs - 1500), endMs: cut.startMs },
    { startMs: cut.endMs, endMs: Math.min(duration, cut.endMs + 1500) },
  ].filter((part) => part.endMs - part.startMs >= Math.ceil(1000 / (metadata.fps || 24)));
  if (!segments.length) throw new Error("There is too little footage on either side to preview this cut.");
  const args = buildConcatArgs(input, output, segments, metadata.hasAudio, metadata, { seekEachSegment: true });
  await spawnProcess(getBinaryCommand("ffmpeg"), args, { signal, timeoutMs: 30_000 });
}

export async function detectSilenceIntervalsMs(
  inputPath: string,
  durationMs: number,
  thresholdDb = -35,
  minSilenceMs = 600,
  signal?: AbortSignal,
): Promise<TimeRangeMs[]> {
  const ffmpegCmd = getBinaryCommand("ffmpeg");
  const minSec = msToSecondsString(minSilenceMs);
  const { stderr } = await spawnProcess(
    ffmpegCmd,
    [
      "-hide_banner",
      "-nostats",
      "-i",
      inputPath,
      "-vn",
      "-af",
      `silencedetect=noise=${thresholdDb}dB:d=${minSec}`,
      "-f",
      "null",
      "-",
    ],
    { timeoutMs: 60_000, signal },
  );

  const intervals: TimeRangeMs[] = [];
  let pendingStartMs: number | null = null;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*([0-9.+-]+)/);
    if (startMatch) {
      const sec = Number(startMatch[1]);
      if (Number.isFinite(sec)) {
        pendingStartMs = Math.max(0, Math.round(sec * 1000));
      }
      continue;
    }

    const endMatch = line.match(/silence_end:\s*([0-9.+-]+)/);
    if (endMatch && pendingStartMs !== null) {
      const sec = Number(endMatch[1]);
      const endMs = Number.isFinite(sec)
        ? Math.min(durationMs, Math.round(sec * 1000))
        : durationMs;
      if (endMs > pendingStartMs) {
        intervals.push({ startMs: pendingStartMs, endMs });
      }
      pendingStartMs = null;
    }
  }

  if (pendingStartMs !== null && durationMs > pendingStartMs) {
    intervals.push({ startMs: pendingStartMs, endMs: durationMs });
  }

  return intervals;
}

function invertSilencesToKeepRanges(
  durationMs: number,
  silences: readonly TimeRangeMs[],
  paddingMs: number,
): TimeRangeMs[] {
  const trimmedSilences = silences
    .map((s) => ({
      startMs: s.startMs + paddingMs,
      endMs: s.endMs - paddingMs,
    }))
    .filter((s) => s.endMs - s.startMs >= 150)
    .sort((a, b) => a.startMs - b.startMs);

  const keep: TimeRangeMs[] = [];
  let cursor = 0;

  for (const sil of trimmedSilences) {
    if (sil.startMs > cursor) {
      keep.push({ startMs: cursor, endMs: sil.startMs });
    }
    cursor = Math.max(cursor, sil.endMs);
  }

  if (cursor < durationMs) {
    keep.push({ startMs: cursor, endMs: durationMs });
  }

  const merged: TimeRangeMs[] = [];
  for (const seg of keep) {
    if (seg.endMs - seg.startMs < 80) continue;
    const last = merged[merged.length - 1];
    if (last && seg.startMs - last.endMs < 120) {
      last.endMs = seg.endMs;
    } else {
      merged.push({ ...seg });
    }
  }

  return merged;
}

function mergeCloseKeepRanges(ranges: readonly TimeRangeMs[]): TimeRangeMs[] {
  const sorted = [...ranges]
    .filter((r) => r.endMs - r.startMs >= 80)
    .sort((a, b) => a.startMs - b.startMs);
  const merged: TimeRangeMs[] = [];
  for (const seg of sorted) {
    const last = merged[merged.length - 1];
    if (last && seg.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, seg.endMs);
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

async function detectSilenceIntervalsWithFallback(
  inputPath: string,
  durationMs: number,
  thresholdDb = -35,
  minSilenceMs = 600,
  signal?: AbortSignal,
): Promise<TimeRangeMs[]> {
  const candidates =
    thresholdDb <= -35
      ? [thresholdDb, -28, -25]
      : [thresholdDb];

  for (const candidateDb of candidates) {
    const intervals = await detectSilenceIntervalsMs(
      inputPath,
      durationMs,
      candidateDb,
      minSilenceMs,
      signal,
    );
    if (intervals.length > 0) {
      return intervals;
    }
  }
  return [];
}

export async function estimateSilenceSavingsSec(
  inputPath: string,
  durationSec: number,
  thresholdDb = -35,
  minSilenceMs = 550,
  paddingMs = 120,
): Promise<number> {
  const durationMs = durationSecToMs(durationSec);
  const silences = await detectSilenceIntervalsWithFallback(
    inputPath,
    durationMs,
    thresholdDb,
    minSilenceMs,
  );
  if (silences.length === 0) return 0;
  const keep = invertSilencesToKeepRanges(durationMs, silences, paddingMs);
  const keptMs = keep.reduce((sum, s) => sum + (s.endMs - s.startMs), 0);
  return Math.max(0, Math.round(((durationMs - keptMs) / 1000) * 100) / 100);
}

function subtractCutsFromKeepRanges(
  baseRanges: readonly TimeRangeMs[],
  cuts: readonly TimeRangeMs[],
): TimeRangeMs[] {
  let current = baseRanges.map((r) => ({ ...r }));
  const sortedCuts = [...cuts].sort((a, b) => a.startMs - b.startMs);

  for (const cut of sortedCuts) {
    const next: TimeRangeMs[] = [];
    for (const seg of current) {
      if (cut.endMs <= seg.startMs || cut.startMs >= seg.endMs) {
        next.push(seg);
        continue;
      }
      if (cut.startMs > seg.startMs) {
        next.push({ startMs: seg.startMs, endMs: cut.startMs });
      }
      if (seg.endMs > cut.endMs) {
        next.push({ startMs: cut.endMs, endMs: seg.endMs });
      }
    }
    current = next;
  }

  return current;
}

function canExecuteAsSingleBatch(ops: readonly ExecutableEditOperation[]): boolean {
  if (ops.some((o) => o.type === "zoom")) return false;
  // Also require that if remove_silence is present, no explicit trim/cut comes after it
  // (since cut timestamps would be relative to post-silence timeline)
  const silenceIdx = ops.findIndex((o) => o.type === "remove_silence");
  if (silenceIdx !== -1) {
    const after = ops.slice(silenceIdx + 1);
    if (
      after.some(
        (o) =>
          o.type === "trim_start" ||
          o.type === "trim_end" ||
          o.type === "cut_segment" ||
          o.type === "remove_silence",
      )
    ) {
      return false;
    }
  }
  return true;
}

async function executeSingleBatchPass(
  inputPath: string,
  outputPath: string,
  ops: readonly ExecutableEditOperation[],
  inputMeta: VideoMetadata,
  options: EditExecutionOptions = {},
): Promise<TimeRangeMs[]> {
  const purpose = options.purpose ?? "preview";
  const timeoutMs = options.timeoutMs ?? (purpose === "export" ? 360_000 : 240_000);
  const durationMs = durationSecToMs(inputMeta.durationSec);

  const hasVideoGeometryOp = ops.some(
    (o) =>
      o.type === "trim_start" ||
      o.type === "trim_end" ||
      o.type === "cut_segment" ||
      o.type === "remove_silence" ||
      o.type === "set_aspect_ratio",
  );

  const combinedAf = inputMeta.hasAudio ? buildCombinedAudioFilters(ops) : null;

  // Fast path 1: Audio-only edits (normalize_audio / reduce_noise) -> copy video stream directly!
  if (!hasVideoGeometryOp && combinedAf) {
    const args = [
      "-y",
      "-i",
      inputPath,
      "-c:v",
      "copy",
      "-af",
      combinedAf,
      "-c:a",
      "aac",
      "-b:a",
      purpose === "export" ? "192k" : "128k",
      "-movflags",
      "+faststart",
      outputPath,
    ];
    await runFfmpegWithProgress(args, durationMs, {
      timeoutMs,
      signal: options.signal,
      stage: "Enhancing audio",
      onProgress: options.onProgress,
    });
    return [{ startMs: 0, endMs: durationMs }];
  }

  // Fast path 2: Combined trim/cut/silence + aspect + audio in ONE FFmpeg pass
  let windowStartMs = 0;
  let windowEndMs = durationMs;
  const cuts: TimeRangeMs[] = [];
  let aspectOp: Extract<ExecutableEditOperation, { type: "set_aspect_ratio" }> | null =
    null;
  let silenceOp: Extract<ExecutableEditOperation, { type: "remove_silence" }> | null =
    null;

  for (const op of ops) {
    if (op.type === "trim_start") {
      windowStartMs += op.durationMs;
    } else if (op.type === "trim_end") {
      windowEndMs -= op.durationMs;
    } else if (op.type === "cut_segment") {
      cuts.push({ startMs: op.startMs, endMs: op.endMs });
    } else if (op.type === "set_aspect_ratio") {
      aspectOp = op;
    } else if (op.type === "remove_silence") {
      silenceOp = op;
    }
  }

  if (windowEndMs - windowStartMs < 200) {
    throw new EditValidationError(
      "Trimmed result is shorter than 0.2s.",
      "RESULT_TOO_SHORT",
    );
  }

  let keepRanges: TimeRangeMs[] = [{ startMs: windowStartMs, endMs: windowEndMs }];

  if (cuts.length > 0) {
    for (const c of cuts) {
      if (c.endMs > durationMs || c.startMs < 0 || c.endMs <= c.startMs) {
        throw new EditValidationError(
          `Cut range ${(c.startMs / 1000).toFixed(2)}s–${(c.endMs / 1000).toFixed(2)}s is invalid for ${(durationMs / 1000).toFixed(2)}s video.`,
          "TIMESTAMP_OUT_OF_RANGE",
        );
      }
    }
    keepRanges = subtractCutsFromKeepRanges(keepRanges, cuts);
    if (keepRanges.some((range) => range.endMs - range.startMs < 80)) {
      throw new EditValidationError(
        "The selected cuts leave a segment shorter than 0.08s. Adjust the cuts to preserve that segment.",
        "KEPT_SEGMENT_TOO_SHORT",
      );
    }
  }

  const hasOtherSubstantiveEdits =
    cuts.length > 0 ||
    windowStartMs > 0 ||
    windowEndMs < durationMs ||
    Boolean(aspectOp) ||
    Boolean(combinedAf);

  if (silenceOp) {
    options.onProgress?.(4, "Analyzing silent pauses");
    const silences = await detectSilenceIntervalsWithFallback(
      inputPath,
      durationMs,
      silenceOp.silenceThresholdDb,
      silenceOp.minSilenceMs,
      options.signal,
    );
    const nonSilent = invertSilencesToKeepRanges(
      durationMs,
      silences,
      silenceOp.paddingMs,
    );
    const keptBefore = keepRanges.reduce((s, r) => s + (r.endMs - r.startMs), 0);
    // Intersect keepRanges with nonSilent
    const intersected: TimeRangeMs[] = [];
    for (const kr of keepRanges) {
      for (const ns of nonSilent) {
        const s = Math.max(kr.startMs, ns.startMs);
        const e = Math.min(kr.endMs, ns.endMs);
        if (e - s >= 80) intersected.push({ startMs: s, endMs: e });
      }
    }
    const candidateRanges = mergeCloseKeepRanges(intersected);
    const keptAfter = candidateRanges.reduce((s, r) => s + (r.endMs - r.startMs), 0);

    if (candidateRanges.length === 0) {
      throw new EditValidationError(
        "Entire audio track was classified as silent; adjust threshold or use another edit.",
        "RESULT_TOO_SHORT",
      );
    }

    if (keptBefore - keptAfter < 150) {
      if (!hasOtherSubstantiveEdits) {
        throw new EditValidationError(
          `No excessive silent intervals longer than ${silenceOp.minSilenceMs}ms were detected.`,
          "NO_SILENCE_DETECTED",
        );
      }
      // In compound edits (e.g., filler cuts + noise reduction + remove silence), keep other edits cleanly
    } else {
      keepRanges = candidateRanges;
    }
  }

  keepRanges = mergeCloseKeepRanges(keepRanges);
  const totalKeptMs = keepRanges.reduce((s, r) => s + (r.endMs - r.startMs), 0);
  if (keepRanges.length === 0 || totalKeptMs < 200) {
    throw new EditValidationError(
      "Edit leaves less than 0.2s of video.",
      "RESULT_TOO_SHORT",
    );
  }

  const videoFilter = aspectOp ? buildAspectFilter(aspectOp) : null;
  const args = buildConcatArgs(inputPath, outputPath, keepRanges, inputMeta.hasAudio, inputMeta, {
    videoFilter,
    audioFilter: combinedAf,
    purpose,
  });

  await runFfmpegWithProgress(args, totalKeptMs, {
    timeoutMs,
    signal: options.signal,
    stage: purpose === "export" ? "Encoding final MP4" : "Rendering preview",
    onProgress: options.onProgress,
    minPct: silenceOp ? 8 : 2,
    maxPct: 98,
  });
  return keepRanges;
}

async function executeSingleOperation(
  inputPath: string,
  outputPath: string,
  op: ExecutableEditOperation,
  currentMeta: VideoMetadata,
  options: EditExecutionOptions = {},
): Promise<TimeRangeMs[]> {
  if (op.type !== "zoom") {
    return executeSingleBatchPass(inputPath, outputPath, [op], currentMeta, options);
  }

  const purpose = options.purpose ?? "preview";
  const timeoutMs = options.timeoutMs ?? (purpose === "export" ? 360_000 : 240_000);
  const { preset, crf } = resolveEncodeSettings(purpose);
  const durationMs = durationSecToMs(currentMeta.durationSec);
  const evenW = Math.max(2, Math.floor(currentMeta.width / 2) * 2);
  const evenH = Math.max(2, Math.floor(currentMeta.height / 2) * 2);

  if (op.animation === "smooth") {
    const start = op.startMs / 1000;
    const end = op.endMs / 1000;
    const transition = Math.min(0.4, (end - start) / 2);
    const amount = op.scale - 1;
    const factor = `1+${amount}*max(0\,min(1\,min((t-${start})/${transition}\,(${end}-t)/${transition})))`;
    const filter = `scale=w='trunc(${evenW}*(${factor})/2)*2':h='trunc(${evenH}*(${factor})/2)*2':eval=frame:flags=lanczos,crop=${evenW}:${evenH}:(iw-ow)/2:(ih-oh)/2,setsar=1`;
    await runFfmpegWithProgress(
      ["-y", "-i", inputPath, "-vf", filter, ...buildEncodeArgs(currentMeta.hasAudio, preset, crf), outputPath],
      durationMs,
      { timeoutMs, signal: options.signal, stage: "Animating zoom", onProgress: options.onProgress },
    );
    return [{ startMs: 0, endMs: durationMs }];
  }

  const segments: Array<{ startMs: number; endMs: number; zoomed: boolean }> = [];
  if (op.startMs > 30) {
    segments.push({ startMs: 0, endMs: op.startMs, zoomed: false });
  }
  segments.push({ startMs: op.startMs, endMs: op.endMs, zoomed: true });
  if (op.endMs < durationMs - 30) {
    segments.push({ startMs: op.endMs, endMs: durationMs, zoomed: false });
  }

  if (segments.length === 1) {
    const cropFilter = `crop=iw/${op.scale}:ih/${op.scale}:(iw-iw/${op.scale})/2:(ih-ih/${op.scale})/2,scale=${evenW}:${evenH}:flags=lanczos,setsar=1`;
    const args = [
      "-y",
      "-ss",
      msToSecondsString(op.startMs),
      "-to",
      msToSecondsString(op.endMs),
      "-i",
      inputPath,
      "-vf",
      cropFilter,
      ...buildEncodeArgs(currentMeta.hasAudio, preset, crf),
      outputPath,
    ];
    await runFfmpegWithProgress(args, op.endMs - op.startMs, {
      timeoutMs,
      signal: options.signal,
      stage: "Applying zoom",
      onProgress: options.onProgress,
    });
    return [{ startMs: op.startMs, endMs: op.endMs }];
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  segments.forEach((seg, idx) => {
    const startSec = msToSecondsString(seg.startMs);
    const endSec = msToSecondsString(seg.endMs);
    if (seg.zoomed) {
      filterParts.push(
        `[0:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,crop=iw/${op.scale}:ih/${op.scale}:(iw-iw/${op.scale})/2:(ih-ih/${op.scale})/2,scale=${evenW}:${evenH}:flags=lanczos,setsar=1[v${idx}]`,
      );
    } else {
      filterParts.push(
        `[0:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,scale=${evenW}:${evenH},setsar=1[v${idx}]`,
      );
    }

    if (currentMeta.hasAudio) {
      filterParts.push(
        `[0:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS[a${idx}]`,
      );
      concatInputs.push(`[v${idx}][a${idx}]`);
    } else {
      concatInputs.push(`[v${idx}]`);
    }
  });

  const audioCount = currentMeta.hasAudio ? 1 : 0;
  const outStreams = currentMeta.hasAudio ? "[vout][aout]" : "[vout]";
  filterParts.push(
    `${concatInputs.join("")}concat=n=${segments.length}:v=1:a=${audioCount}${outStreams}`,
  );

  const args = [
    "-y",
    "-i",
    inputPath,
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    "[vout]",
  ];
  if (currentMeta.hasAudio) {
    args.push("-map", "[aout]");
  }
  args.push(...buildEncodeArgs(currentMeta.hasAudio, preset, crf), outputPath);
  await runFfmpegWithProgress(args, durationMs, {
    timeoutMs,
    signal: options.signal,
    stage: "Applying zoom",
    onProgress: options.onProgress,
  });
  return [{ startMs: 0, endMs: durationMs }];
}

/**
 * Applies one or more validated operations deterministically via FFmpeg,
 * combining compatible operations into single-pass execution when possible
 * and verifying the final rendered MP4 via FFprobe.
 */
export async function applyEditOperations(params: {
  inputPath: string;
  outputPath: string;
  tmpDir: string;
  inputMetadata: VideoMetadata;
  inputTimelineMap?: readonly TimelineSegment[];
  operations: readonly ExecutableEditOperation[];
  purpose?: RenderPurpose;
  signal?: AbortSignal;
  onProgress?: ProgressCallback;
  timeoutMs?: number;
}): Promise<ApplyEditsResult> {
  // Validate single non-cut ops sequentially; multi-cut batches are validated against base duration
  const hasMultipleCuts =
    params.operations.filter((o) => o.type === "cut_segment").length > 1;
  const executableOps = hasMultipleCuts
    ? params.operations
    : validateOperationsSequence(params.operations, params.inputMetadata);

  const purpose = params.purpose ?? "preview";
  const intermediatePaths: string[] = [];
  let currentInput = params.inputPath;
  let currentMeta = params.inputMetadata;
  let currentMap =
    params.inputTimelineMap && params.inputTimelineMap.length > 0
      ? [...params.inputTimelineMap]
      : createInitialTimelineMap(durationSecToMs(params.inputMetadata.durationSec));

  const tempFinal = path.join(params.tmpDir, `render-${randomUUID()}.mp4`);
  intermediatePaths.push(tempFinal);

  try {
    if (canExecuteAsSingleBatch(executableOps)) {
      const keptRanges = await executeSingleBatchPass(
        currentInput,
        tempFinal,
        executableOps,
        currentMeta,
        {
          purpose,
          signal: params.signal,
          onProgress: params.onProgress,
          timeoutMs: params.timeoutMs,
        },
      );
      currentMap = composeTimelineMap(currentMap, keptRanges);
    } else {
      for (let i = 0; i < executableOps.length; i++) {
        const op = executableOps[i]!;
        validateOperationAgainstMetadata(op, currentMeta);

        const isLast = i === executableOps.length - 1;
        const stepOutput = isLast
          ? tempFinal
          : path.join(params.tmpDir, `step-${randomUUID()}.mp4`);

        if (!isLast) {
          intermediatePaths.push(stepOutput);
        }

        const sliceStart = Math.round((i / executableOps.length) * 95);
        const sliceEnd = Math.round(((i + 1) / executableOps.length) * 95);

        const keptRanges = await executeSingleOperation(
          currentInput,
          stepOutput,
          op,
          currentMeta,
          {
            purpose: isLast ? purpose : "preview",
            signal: params.signal,
            timeoutMs: params.timeoutMs,
            onProgress: params.onProgress
              ? (pct, stage) => {
                  const scaled =
                    sliceStart + Math.round((pct / 100) * (sliceEnd - sliceStart));
                  params.onProgress?.(scaled, stage);
                }
              : undefined,
          },
        );
        currentMap = composeTimelineMap(currentMap, keptRanges);
        currentMeta = await probeVideo(stepOutput);
        currentInput = stepOutput;
      }
    }

    params.onProgress?.(99, "Finalizing preview");
    await moveAtomically(tempFinal, params.outputPath);
    const verifiedMeta = await probeVideo(params.outputPath);
    params.onProgress?.(100, "Complete");

    return {
      outputPath: params.outputPath,
      metadata: verifiedMeta,
      timelineMap: currentMap,
    };
  } finally {
    await Promise.all(
      intermediatePaths.map((p) => unlink(p).catch(() => undefined)),
    );
  }
}

/**
 * Renders a full-quality faststart H.264/AAC MP4 export directly from original media
 * and committed revision operations (or from active revision media if no replay chain provided).
 */
export async function exportProjectMp4(params: {
  inputPath: string;
  outputPath: string;
  tmpDir: string;
  metadata: VideoMetadata;
  originalInputPath?: string;
  originalMetadata?: VideoMetadata;
  revisionsOperations?: ReadonlyArray<readonly ExecutableEditOperation[]>;
  signal?: AbortSignal;
  onProgress?: ProgressCallback;
  captionSrt?: string;
}): Promise<VideoMetadata> {
  if (params.captionSrt) {
    // Use a generated relative filename in a controlled working directory so
    // user text and paths never become FFmpeg filter expressions.
    const directory = path.resolve(params.tmpDir);
    const id = randomUUID();
    const captionName = `captions-${id}.srt`;
    const captionPath = path.join(directory, captionName);
    const basePath = path.join(directory, `caption-base-${id}.mp4`);
    const renderedPath = path.join(directory, `caption-render-${id}.mp4`);
    try {
      await writeFile(captionPath, params.captionSrt, "utf8");
      const base = await exportProjectMp4({ ...params, outputPath: basePath, captionSrt: undefined, onProgress: params.onProgress ? (pct, stage) => params.onProgress?.(Math.round(pct * 0.75), stage) : undefined });
      await runFfmpegWithProgress([
        "-y", "-i", basePath,
        "-vf", `subtitles=filename=${captionName}:force_style='FontName=Noto Sans,FontSize=18,PrimaryColour=&H00FFFFFF,OutlineColour=&H00130D18,BorderStyle=1,Outline=2,Shadow=1,Alignment=2,MarginV=25'`,
        "-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-c:a", "copy", "-movflags", "+faststart", renderedPath,
      ], durationSecToMs(base.durationSec), { cwd: directory, timeoutMs: 360_000, signal: params.signal, stage: "Adding captions", minPct: 75, maxPct: 98, onProgress: params.onProgress });
      await moveAtomically(renderedPath, params.outputPath);
      const verified = await probeVideo(params.outputPath);
      params.onProgress?.(100, "Export complete");
      return verified;
    } finally {
      await Promise.all([captionPath, basePath, renderedPath].map((file) => unlink(file).catch(() => undefined)));
    }
  }
  const revisions = (params.revisionsOperations ?? []).filter((ops) => ops.length > 0);
  if (params.originalInputPath && params.originalMetadata && revisions.length > 0) {
    const tempOutputs: string[] = [];
    let currentInput = params.originalInputPath;
    let currentMeta = params.originalMetadata;
    const tempExport = path.join(params.tmpDir, `export-${randomUUID()}.mp4`);
    tempOutputs.push(tempExport);

    try {
      for (let i = 0; i < revisions.length; i++) {
        const ops = revisions[i]!;
        const isLast = i === revisions.length - 1;
        const stepOut = isLast
          ? tempExport
          : path.join(params.tmpDir, `export-step-${randomUUID()}.mp4`);
        if (!isLast) tempOutputs.push(stepOut);

        const sliceStart = Math.round((i / revisions.length) * 95);
        const sliceEnd = Math.round(((i + 1) / revisions.length) * 95);

        const res = await applyEditOperations({
          inputPath: currentInput,
          outputPath: stepOut,
          tmpDir: params.tmpDir,
          inputMetadata: currentMeta,
          operations: ops,
          purpose: "export",
          signal: params.signal,
          timeoutMs: 360_000,
          onProgress: params.onProgress
            ? (pct, stage) => {
                const scaled =
                  sliceStart + Math.round((pct / 100) * (sliceEnd - sliceStart));
                params.onProgress?.(scaled, stage);
              }
            : undefined,
        });
        currentInput = stepOut;
        currentMeta = res.metadata;
      }

      params.onProgress?.(99, "Finalizing MP4 export");
      await moveAtomically(tempExport, params.outputPath);
      const verified = await probeVideo(params.outputPath);
      params.onProgress?.(100, "Export complete");
      return verified;
    } finally {
      await Promise.all(tempOutputs.map((p) => unlink(p).catch(() => undefined)));
    }
  }

  const tempExport = path.join(params.tmpDir, `export-${randomUUID()}.mp4`);
  const evenW = Math.max(2, Math.floor(params.metadata.width / 2) * 2);
  const evenH = Math.max(2, Math.floor(params.metadata.height / 2) * 2);
  const durationMs = durationSecToMs(params.metadata.durationSec);

  try {
    const args = [
      "-y",
      "-i",
      params.inputPath,
      "-vf",
      `scale=${evenW}:${evenH},setsar=1`,
      ...buildEncodeArgs(params.metadata.hasAudio, "fast", "20"),
      tempExport,
    ];
    await runFfmpegWithProgress(args, durationMs, {
      timeoutMs: 360_000,
      signal: params.signal,
      stage: "Encoding final MP4",
      onProgress: params.onProgress,
    });
    params.onProgress?.(99, "Finalizing MP4 export");
    await moveAtomically(tempExport, params.outputPath);
    const verified = await probeVideo(params.outputPath);
    params.onProgress?.(100, "Export complete");
    return verified;
  } finally {
    await unlink(tempExport).catch(() => undefined);
  }
}
