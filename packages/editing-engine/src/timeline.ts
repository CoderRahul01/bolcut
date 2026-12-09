import type {
  EditOperation,
  ExecutableEditOperation,
  TimelineSegment,
  VideoMetadata,
} from "@bolcut/shared";

export class EditValidationError extends Error {
  public readonly code: string;

  constructor(message: string, code = "INVALID_EDIT_OPERATION") {
    super(message);
    this.name = "EditValidationError";
    this.code = code;
  }
}

export function durationSecToMs(durationSec: number): number {
  return Math.max(1, Math.round(durationSec * 1000));
}

export function msToSecondsString(ms: number): string {
  return (ms / 1000).toFixed(3);
}

export function createInitialTimelineMap(durationMs: number): TimelineSegment[] {
  return [
    {
      sourceStartMs: 0,
      sourceEndMs: durationMs,
      outputStartMs: 0,
      outputEndMs: durationMs,
    },
  ];
}

/**
 * Composes an existing source->prevOutput timeline map with kept segments from prevOutput->nextOutput.
 */
export function composeTimelineMap(
  previousMap: readonly TimelineSegment[],
  keptRangesInPrev: ReadonlyArray<{ startMs: number; endMs: number }>,
): TimelineSegment[] {
  const result: TimelineSegment[] = [];
  let outputCursor = 0;

  for (const keep of keptRangesInPrev) {
    if (keep.endMs <= keep.startMs) continue;

    for (const seg of previousMap) {
      const overlapStart = Math.max(keep.startMs, seg.outputStartMs);
      const overlapEnd = Math.min(keep.endMs, seg.outputEndMs);
      if (overlapEnd <= overlapStart) continue;

      const offsetInSegStart = overlapStart - seg.outputStartMs;
      const offsetInSegEnd = overlapEnd - seg.outputStartMs;
      const len = overlapEnd - overlapStart;

      result.push({
        sourceStartMs: seg.sourceStartMs + offsetInSegStart,
        sourceEndMs: seg.sourceStartMs + offsetInSegEnd,
        outputStartMs: outputCursor,
        outputEndMs: outputCursor + len,
      });
      outputCursor += len;
    }
  }

  return result;
}

export function mapOutputToSourceMs(
  timelineMap: readonly TimelineSegment[],
  outputMs: number,
): number | null {
  for (const seg of timelineMap) {
    if (outputMs >= seg.outputStartMs && outputMs < seg.outputEndMs) {
      return seg.sourceStartMs + (outputMs - seg.outputStartMs);
    }
  }
  // Only the final endpoint belongs to the end of the preceding segment.
  const last = timelineMap.at(-1);
  return last && outputMs === last.outputEndMs ? last.sourceEndMs : null;
}

/**
 * Validates a single edit operation against current video metadata and returns
 * an estimated resulting VideoMetadata for validating subsequent operations in a sequence.
 */
export function validateOperationAgainstMetadata(
  op: ExecutableEditOperation,
  metadata: VideoMetadata,
): VideoMetadata {
  const durationMs = durationSecToMs(metadata.durationSec);
  const minRemainingMs = 200;

  switch (op.type) {
    case "trim_start": {
      if (op.durationMs <= 0) {
        throw new EditValidationError("trim_start duration must be greater than 0 ms.");
      }
      if (op.durationMs >= durationMs - minRemainingMs) {
        throw new EditValidationError(
          `Cannot trim ${(op.durationMs / 1000).toFixed(2)}s from start: video duration is only ${(durationMs / 1000).toFixed(2)}s.`,
          "TIMESTAMP_OUT_OF_RANGE",
        );
      }
      const nextDurationMs = durationMs - op.durationMs;
      return { ...metadata, durationSec: Math.round(nextDurationMs) / 1000 };
    }

    case "trim_end": {
      if (op.durationMs <= 0) {
        throw new EditValidationError("trim_end duration must be greater than 0 ms.");
      }
      if (op.durationMs >= durationMs - minRemainingMs) {
        throw new EditValidationError(
          `Cannot trim ${(op.durationMs / 1000).toFixed(2)}s from end: video duration is only ${(durationMs / 1000).toFixed(2)}s.`,
          "TIMESTAMP_OUT_OF_RANGE",
        );
      }
      const nextDurationMs = durationMs - op.durationMs;
      return { ...metadata, durationSec: Math.round(nextDurationMs) / 1000 };
    }

    case "cut_segment": {
      if (op.startMs < 0 || op.endMs <= op.startMs) {
        throw new EditValidationError(
          "Cut range must satisfy 0 <= startMs < endMs.",
          "INVALID_TIME_RANGE",
        );
      }
      if (op.startMs >= durationMs) {
        throw new EditValidationError(
          `Cut start ${(op.startMs / 1000).toFixed(2)}s exceeds video duration (${(durationMs / 1000).toFixed(2)}s).`,
          "TIMESTAMP_OUT_OF_RANGE",
        );
      }
      if (op.endMs > durationMs) {
        throw new EditValidationError(
          `Cut end ${(op.endMs / 1000).toFixed(2)}s exceeds video duration (${(durationMs / 1000).toFixed(2)}s).`,
          "TIMESTAMP_OUT_OF_RANGE",
        );
      }
      const cutDuration = op.endMs - op.startMs;
      if (durationMs - cutDuration < minRemainingMs) {
        throw new EditValidationError(
          "Cut would leave less than 0.2s of video.",
          "RESULT_TOO_SHORT",
        );
      }
      return {
        ...metadata,
        durationSec: Math.round(durationMs - cutDuration) / 1000,
      };
    }

    case "remove_silence": {
      if (!metadata.hasAudio) {
        throw new EditValidationError(
          "Cannot remove silence because this video has no audio track.",
          "NO_AUDIO_TRACK",
        );
      }
      return metadata;
    }

    case "normalize_audio": {
      if (!metadata.hasAudio) {
        throw new EditValidationError(
          "Cannot normalize audio because this video has no audio track.",
          "NO_AUDIO_TRACK",
        );
      }
      return metadata;
    }

    case "reduce_noise": {
      if (!metadata.hasAudio) {
        throw new EditValidationError(
          "Cannot reduce background noise because this video has no audio track.",
          "NO_AUDIO_TRACK",
        );
      }
      return metadata;
    }

    case "zoom": {
      if (op.startMs < 0 || op.endMs <= op.startMs) {
        throw new EditValidationError(
          "Zoom range must satisfy 0 <= startMs < endMs.",
          "INVALID_TIME_RANGE",
        );
      }
      if (op.endMs > durationMs) {
        throw new EditValidationError(
          `Zoom end ${(op.endMs / 1000).toFixed(2)}s exceeds video duration (${(durationMs / 1000).toFixed(2)}s).`,
          "TIMESTAMP_OUT_OF_RANGE",
        );
      }
      return metadata;
    }

    case "set_aspect_ratio": {
      const dims = getAspectDimensions(op.aspectRatio);
      return {
        ...metadata,
        width: dims.width,
        height: dims.height,
      };
    }
  }
}

export function validateOperationsSequence(
  operations: readonly EditOperation[],
  initialMetadata: VideoMetadata,
): ExecutableEditOperation[] {
  if (operations.length === 0) {
    throw new EditValidationError("At least one edit operation is required.", "EMPTY_OPERATIONS");
  }

  let simulated = initialMetadata;
  const executable: ExecutableEditOperation[] = [];

  for (const op of operations) {
    if (op.type === "undo") {
      throw new EditValidationError(
        "Undo must be invoked as a standalone undo action rather than combined with render edits.",
        "INVALID_COMPOUND_UNDO",
      );
    }
    simulated = validateOperationAgainstMetadata(op, simulated);
    executable.push(op);
  }

  return executable;
}

export function getAspectDimensions(aspectRatio: "16:9" | "9:16" | "1:1"): {
  width: number;
  height: number;
} {
  switch (aspectRatio) {
    case "16:9":
      return { width: 1280, height: 720 };
    case "9:16":
      return { width: 720, height: 1280 };
    case "1:1":
      return { width: 720, height: 720 };
  }
}

export function describeOperation(op: EditOperation): string {
  switch (op.type) {
    case "trim_start":
      return `Trim first ${(op.durationMs / 1000).toFixed(2)}s`;
    case "trim_end":
      return `Trim last ${(op.durationMs / 1000).toFixed(2)}s`;
    case "cut_segment":
      return `Cut ${(op.startMs / 1000).toFixed(2)}s–${(op.endMs / 1000).toFixed(2)}s`;
    case "remove_silence":
      return `Remove silences > ${op.minSilenceMs}ms`;
    case "normalize_audio":
      return `Normalize audio (${op.targetLufs} LUFS)`;
    case "reduce_noise":
      return `Reduce background noise (${op.strength})`;
    case "zoom":
      return `Zoom ${op.scale}x (${(op.startMs / 1000).toFixed(2)}s–${(op.endMs / 1000).toFixed(2)}s)`;
    case "set_aspect_ratio":
      return `Set aspect ratio ${op.aspectRatio} (${op.framing})`;
    case "undo":
      return "Undo last edit";
  }
}
