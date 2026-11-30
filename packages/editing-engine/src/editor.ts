import { randomUUID } from "node:crypto";
import { copyFile, rename, unlink } from "node:fs/promises";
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
  preset: "superfast" | "veryfast" | "fast" = "superfast",
  crf = "22",
): string[] {
  const args = [
    "-c:v",
    "libx264",
    "-preset",
    preset,
    "-crf",
    crf,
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
  options: { videoFilter?: string | null; audioFilter?: string | null } = {},
): string[] {
  const vfTail = options.videoFilter || "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
  const afTail = options.audioFilter || null;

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
    args.push(...buildEncodeArgs(hasAudio), outputPath);
    return args;
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  segments.forEach((seg, idx) => {
    const startSec = msToSecondsString(seg.startMs);
    const endSec = msToSecondsString(seg.endMs);
    filterParts.push(
      `[0:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1[v${idx}]`,
    );
    if (hasAudio) {
      filterParts.push(
        `[0:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS[a${idx}]`,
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
    "-i",
    inputPath,
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    videoMap,
  ];
  if (hasAudio) {
    args.push("-map", audioMap);
  }
  args.push(...buildEncodeArgs(hasAudio), outputPath);
  return args;
}

export async function detectSilenceIntervalsMs(
  inputPath: string,
  durationMs: number,
  thresholdDb = -35,
  minSilenceMs = 600,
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
      "-af",
      `silencedetect=noise=${thresholdDb}dB:d=${minSec}`,
      "-f",
      "null",
      "-",
    ],
    { timeoutMs: 60_000 },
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

export async function estimateSilenceSavingsSec(
  inputPath: string,
  durationSec: number,
  thresholdDb = -35,
  minSilenceMs = 550,
  paddingMs = 120,
): Promise<number> {
  const durationMs = durationSecToMs(durationSec);
  const silences = await detectSilenceIntervalsMs(
    inputPath,
    durationMs,
    thresholdDb,
    minSilenceMs,
  );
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
      if (cut.startMs - seg.startMs > 40) {
        next.push({ startMs: seg.startMs, endMs: cut.startMs });
      }
      if (seg.endMs - cut.endMs > 40) {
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
): Promise<TimeRangeMs[]> {
  const ffmpegCmd = getBinaryCommand("ffmpeg");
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
      "128k",
      "-movflags",
      "+faststart",
      outputPath,
    ];
    await spawnProcess(ffmpegCmd, args, { timeoutMs: 180_000 });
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
  }

  if (silenceOp) {
    const silences = await detectSilenceIntervalsMs(
      inputPath,
      durationMs,
      silenceOp.silenceThresholdDb,
      silenceOp.minSilenceMs,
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
    keepRanges = intersected;
    const keptAfter = keepRanges.reduce((s, r) => s + (r.endMs - r.startMs), 0);
    if (keepRanges.length === 0) {
      throw new EditValidationError(
        "Entire audio track was classified as silent; adjust threshold or use another edit.",
        "RESULT_TOO_SHORT",
      );
    }
    if (keptBefore - keptAfter < 150) {
      throw new EditValidationError(
        `No excessive silent intervals longer than ${silenceOp.minSilenceMs}ms were detected.`,
        "NO_SILENCE_DETECTED",
      );
    }
  }

  const totalKeptMs = keepRanges.reduce((s, r) => s + (r.endMs - r.startMs), 0);
  if (keepRanges.length === 0 || totalKeptMs < 200) {
    throw new EditValidationError(
      "Edit leaves less than 0.2s of video.",
      "RESULT_TOO_SHORT",
    );
  }

  const videoFilter = aspectOp ? buildAspectFilter(aspectOp) : null;
  const args = buildConcatArgs(inputPath, outputPath, keepRanges, inputMeta.hasAudio, {
    videoFilter,
    audioFilter: combinedAf,
  });

  await spawnProcess(ffmpegCmd, args, { timeoutMs: 240_000 });
  return keepRanges;
}

async function executeSingleOperation(
  inputPath: string,
  outputPath: string,
  op: ExecutableEditOperation,
  currentMeta: VideoMetadata,
): Promise<TimeRangeMs[]> {
  if (op.type !== "zoom") {
    return executeSingleBatchPass(inputPath, outputPath, [op], currentMeta);
  }

  const ffmpegCmd = getBinaryCommand("ffmpeg");
  const durationMs = durationSecToMs(currentMeta.durationSec);
  const evenW = Math.max(2, Math.floor(currentMeta.width / 2) * 2);
  const evenH = Math.max(2, Math.floor(currentMeta.height / 2) * 2);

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
      ...buildEncodeArgs(currentMeta.hasAudio),
      outputPath,
    ];
    await spawnProcess(ffmpegCmd, args, { timeoutMs: 180_000 });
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
  args.push(...buildEncodeArgs(currentMeta.hasAudio), outputPath);
  await spawnProcess(ffmpegCmd, args, { timeoutMs: 180_000 });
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
}): Promise<ApplyEditsResult> {
  // Validate single non-cut ops sequentially; multi-cut batches are validated against base duration
  const hasMultipleCuts =
    params.operations.filter((o) => o.type === "cut_segment").length > 1;
  const executableOps = hasMultipleCuts
    ? params.operations
    : validateOperationsSequence(params.operations, params.inputMetadata);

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

        const keptRanges = await executeSingleOperation(
          currentInput,
          stepOutput,
          op,
          currentMeta,
        );
        currentMap = composeTimelineMap(currentMap, keptRanges);
        currentMeta = await probeVideo(stepOutput);
        currentInput = stepOutput;
      }
    }

    await moveAtomically(tempFinal, params.outputPath);
    const verifiedMeta = await probeVideo(params.outputPath);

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
 * Renders a faststart H.264/AAC MP4 export from the active revision file.
 */
export async function exportProjectMp4(params: {
  inputPath: string;
  outputPath: string;
  tmpDir: string;
  metadata: VideoMetadata;
}): Promise<VideoMetadata> {
  const ffmpegCmd = getBinaryCommand("ffmpeg");
  const tempExport = path.join(params.tmpDir, `export-${randomUUID()}.mp4`);
  const evenW = Math.max(2, Math.floor(params.metadata.width / 2) * 2);
  const evenH = Math.max(2, Math.floor(params.metadata.height / 2) * 2);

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
    await spawnProcess(ffmpegCmd, args, { timeoutMs: 240_000 });
    await moveAtomically(tempExport, params.outputPath);
    return await probeVideo(params.outputPath);
  } finally {
    await unlink(tempExport).catch(() => undefined);
  }
}
