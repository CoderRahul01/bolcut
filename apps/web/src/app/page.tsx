"use client";

import { StudioHome } from "@/components/StudioHome";

import type {
  AspectRatio,
  EditOperation,
  HealthResponse,
  ProjectDetailsResponse,
  RenderJob,
  TranscriptResponse,
  VideoAsset,
  VideoTranscript,
  CaptionCorrection,
  CommandPlanResult,
} from "@bolcut/shared";
import { SPEECH_CLEANUP_COMMAND, selectedReviewOperations, buildRevisionCaptionCues, buildRevisionSrt } from "@bolcut/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LeftToolRail, type ToolCategory } from "@/components/LeftToolRail";
import { Timeline } from "@/components/Timeline";
import { TopBar } from "@/components/TopBar";
import { VideoPreview } from "@/components/VideoPreview";
import {
  VoiceAssistantPanel,
  type AssistantHistoryEntry,
  type PendingProposal,
  type VoiceInteractionState,
} from "@/components/VoiceAssistantPanel";
import {
  ApiRequestError,
  applyProjectCommand,
  applyProjectOperations,
  cancelRenderJob,
  createOrLoadProject,
  fetchHealth,
  fetchProject,
  fetchVideos,
  fetchVideoTranscript,
  fetchCaptionCorrections,
  fetchProjectAiConnection,
  getVideoMediaUrl,
  planProjectCommand,
  pollRenderJob,
  startProjectExport,
  startVideoTranscription,
  saveCaptionCorrection,
  setProjectAiConnection,
  reviewExternalPlan,
  type ProjectAiConnection,
  type ProjectAiProvider,
  transcribeAudio,
  undoProjectEdit,
  uploadVideo,
} from "@/lib/api";
import { formatOperationBullet } from "@/lib/format";

export default function HomePage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [isLoadingHealth, setIsLoadingHealth] = useState(true);

  const [videos, setVideos] = useState<VideoAsset[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [projectDetails, setProjectDetails] =
    useState<ProjectDetailsResponse | null>(null);
  const [isLoadingProject, setIsLoadingProject] = useState(false);

  // Left rail state
  const [activeTab, setActiveTab] = useState<ToolCategory>("media");
  const [panelOpen, setPanelOpen] = useState(false);
  const [showHome, setShowHome] = useState(true);

  // Upload state
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  // Playback synchronization
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Uploaded video transcript state
  const [videoTranscript, setVideoTranscript] = useState<VideoTranscript | null>(
    null,
  );
  const [captionData, setCaptionData] = useState<{ projectId: string; corrections: CaptionCorrection[]; error: string | null } | null>(null);
  const [includeCaptions, setIncludeCaptions] = useState(false);
  const [isSavingCaption, setIsSavingCaption] = useState(false);
  const [isEditingCaption, setIsEditingCaption] = useState(false);
  const [aiConnectionData, setAiConnectionData] = useState<{ projectId: string; connection: ProjectAiConnection | null; error: string | null } | null>(null);
  const [isUpdatingAiConnection, setIsUpdatingAiConnection] = useState(false);
  const captionProjectId = projectDetails?.project.id;
  useEffect(() => {
    if (!captionProjectId) return;
    setIncludeCaptions(false);
    setIsEditingCaption(false);
    let cancelled = false;
    setCaptionData(null);
    void fetchCaptionCorrections(captionProjectId).then((corrections) => {
      if (!cancelled) setCaptionData({ projectId: captionProjectId, corrections, error: null });
    }).catch((error: unknown) => {
      if (!cancelled) setCaptionData({ projectId: captionProjectId, corrections: [], error: error instanceof Error ? error.message : "Could not load caption corrections." });
    });
    return () => { cancelled = true; };
  }, [captionProjectId]);
  useEffect(() => {
    if (!captionProjectId) return;
    let cancelled = false;
    setAiConnectionData(null);
    void fetchProjectAiConnection(captionProjectId).then((connection) => {
      if (!cancelled) setAiConnectionData({ projectId: captionProjectId, connection, error: null });
    }).catch((error: unknown) => {
      if (!cancelled) setAiConnectionData({ projectId: captionProjectId, connection: null, error: error instanceof Error ? error.message : "Could not load AI connection." });
    });
    return () => { cancelled = true; };
  }, [captionProjectId]);
  const [isTranscribingVideo, setIsTranscribingVideo] = useState(false);
  const deferredCommandRef = useRef<{ projectId: string; command: string; pacing: "tight" | "balanced" | "relaxed" } | null>(
    null,
  );

  // Voice & command assistant state
  const [interactionState, setInteractionState] =
    useState<VoiceInteractionState>("ready");
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [commandText, setCommandText] = useState("");
  const [pausePacing, setPausePacing] = useState<"tight" | "balanced" | "relaxed">("balanced");
  const [transcriptMeta, setTranscriptMeta] =
    useState<TranscriptResponse | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [history, setHistory] = useState<AssistantHistoryEntry[]>([]);
  const [pendingProposal, setPendingProposal] = useState<PendingProposal | null>(
    null,
  );
  const [spokenFeedbackEnabled, setSpokenFeedbackEnabled] = useState(false);

  // Jobs
  const [activeJob, setActiveJob] = useState<RenderJob | null>(null);
  const [exportJob, setExportJob] = useState<RenderJob | null>(null);
  const pendingCommandLabelRef = useRef<string | null>(null);
  const submittingRef = useRef(false);

  // MediaRecorder refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingSessionRef = useRef(0);
  const spokenFeedbackRef = useRef(spokenFeedbackEnabled);
  spokenFeedbackRef.current = spokenFeedbackEnabled;
  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = projectDetails?.project.id ?? null;

  const selectedVideo =
    videos.find((v) => v.id === selectedVideoId) ?? videos[0] ?? null;
  const activeRevision = projectDetails?.activeRevision ?? null;
  const cleanupProjectId = !showHome && projectDetails?.project.sourceVideoId === selectedVideo?.id &&
    videoTranscript?.status === "completed" && activeRevision?.metadata.hasAudio ? projectDetails?.project.id : undefined;
  const revisionNumber = activeRevision?.revisionNumber;
  const cleanupKey = JSON.stringify([cleanupProjectId, revisionNumber, pausePacing]);
  const [preparedCleanup, setPreparedCleanup] = useState<{ key: string; plan: CommandPlanResult } | null>(null);
  const cleanupPlan = preparedCleanup?.key === cleanupKey ? preparedCleanup.plan : null;

  useEffect(() => {
    if (!cleanupProjectId) return;
    let current = true;
    const timer = setTimeout(() => {
      void planProjectCommand(cleanupProjectId, SPEECH_CLEANUP_COMMAND, pausePacing).then((plan) => {
        if (current && plan.baseRevisionNumber === revisionNumber && !plan.requiresTranscript) {
          setPreparedCleanup({ key: cleanupKey, plan });
        }
      }).catch(() => { /* The cleanup button can retry a failed background analysis. */ });
    }, 350);
    return () => { current = false; clearTimeout(timer); };
  }, [cleanupProjectId, revisionNumber, pausePacing, cleanupKey]);
  const activeMetadata =
    activeRevision?.metadata ?? selectedVideo?.metadata ?? null;

  const isPlanning = interactionState === "planning";
  const isRendering =
    interactionState === "rendering" ||
    activeJob?.status === "queued" ||
    activeJob?.status === "running" ||
    projectDetails?.project.status === "rendering";

  const speakConcise = useCallback((text: string) => {
    if (
      !spokenFeedbackRef.current ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window) ||
      mediaRecorderRef.current?.state === "recording"
    ) {
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.05;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore synthesis unavailability
    }
  }, []);

  const refreshHealthAndVideos = useCallback(async () => {
    setIsLoadingHealth(true);
    setHealthError(null);
    try {
      const [healthData, videoList] = await Promise.all([
        fetchHealth().catch((err: unknown) => {
          setHealthError(
            err instanceof Error ? err.message : "Backend API unreachable",
          );
          return null;
        }),
        fetchVideos().catch(() => [] as VideoAsset[]),
      ]);

      if (healthData) setHealth(healthData);
      setVideos(videoList);
      setSelectedVideoId((prev) => {
        if (prev && videoList.some((v) => v.id === prev)) return prev;
        return videoList[0]?.id ?? null;
      });
    } finally {
      setIsLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealthAndVideos();
  }, [refreshHealthAndVideos]);

  const loadProjectForVideo = useCallback(async (videoId: string) => {
    recordingSessionRef.current += 1;
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.onstop = null;
      mediaRecorderRef.current.stop();
    }
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    deferredCommandRef.current = null;

    setIsLoadingProject(true);
    setEditError(null);
    setMicError(null);
    setExportJob(null);
    setPendingProposal(null);
    setIsEditingCaption(false);
    setCurrentTimeSec(0);
    setIsPlaying(false);
    setHistory([]);
    setInteractionState("ready");

    try {
      const [details, transcriptRes] = await Promise.all([
        createOrLoadProject(videoId),
        fetchVideoTranscript(videoId).catch(() => null),
      ]);
      setProjectDetails(details);
      setVideoTranscript(transcriptRes?.transcript ?? null);
      setIsTranscribingVideo(transcriptRes?.transcript.status === "processing");

      if (
        details.latestJob &&
        (details.latestJob.status === "queued" ||
          details.latestJob.status === "running")
      ) {
        setActiveJob(details.latestJob);
        setInteractionState("rendering");
      } else {
        setActiveJob(null);
        if (
          details.latestJob?.kind === "export" &&
          details.latestJob.status === "succeeded"
        ) {
          setExportJob(details.latestJob);
        }
      }
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Failed to initialize project.",
      );
      setInteractionState("failed");
    } finally {
      setIsLoadingProject(false);
    }
  }, []);

  useEffect(() => {
    if (selectedVideo?.id) {
      void loadProjectForVideo(selectedVideo.id);
    } else {
      setProjectDetails(null);
      setVideoTranscript(null);
    }
  }, [selectedVideo?.id, loadProjectForVideo]);

  const runDeferredPlan = useCallback(async (projectId: string, command: string, pacing: "tight" | "balanced" | "relaxed") => {
    setInteractionState("planning");
    try {
      const plan = await planProjectCommand(projectId, command, pacing);
      if (activeProjectIdRef.current !== projectId) return;
      if (plan.status === "clarification_needed") {
        const msg = plan.clarification || plan.explanation;
        setInteractionState("clarification_required");
        setHistory((prev) => [
          ...prev,
          {
            id: `clarify-${Date.now()}`,
            userText: command,
            status: "clarification",
            message: msg,
            timestamp: new Date().toISOString(),
          },
        ]);
      } else {
        setPendingProposal({ commandText: command, plan });
        setInteractionState("awaiting_confirmation");
      }
    } catch (err) {
      if (activeProjectIdRef.current !== projectId) return;
      const msg =
        err instanceof Error ? err.message : "Failed to plan editing command.";
      setEditError(msg);
      setInteractionState("failed");
      setHistory((prev) => [
        ...prev,
        {
          id: `plan-err-${Date.now()}`,
          userText: command,
          status: "failed",
          message: msg,
          timestamp: new Date().toISOString(),
        },
      ]);
    }
  }, []);

  // Poll uploaded-video transcript when processing
  const transcriptVideoId = selectedVideo?.id ?? null;
  const transcriptStatus = videoTranscript?.status ?? null;

  useEffect(() => {
    if (!transcriptVideoId || transcriptStatus !== "processing") {
      return;
    }

    let cancelled = false;
    let settled = false;
    const timer = setInterval(() => {
      if (settled || cancelled) return;
      void fetchVideoTranscript(transcriptVideoId)
        .then((res) => {
          if (cancelled || settled) return;
          setVideoTranscript(res.transcript);

          if (res.transcript.status === "completed") {
            settled = true;
            clearInterval(timer);
            setIsTranscribingVideo(false);
            const deferred = deferredCommandRef.current;
            if (deferred) {
              deferredCommandRef.current = null;
              void runDeferredPlan(deferred.projectId, deferred.command, deferred.pacing);
            }
          } else if (res.transcript.status === "failed") {
            settled = true;
            clearInterval(timer);
            setIsTranscribingVideo(false);
            deferredCommandRef.current = null;
            setInteractionState("failed");
            setEditError(res.transcript.error || "Video transcription failed.");
          }
        })
        .catch(() => undefined);
    }, 1000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [transcriptVideoId, transcriptStatus, runDeferredPlan]);

  // Poll active edit / export render job
  const activeJobId = activeJob?.id ?? null;
  const activeJobStatus = activeJob?.status ?? null;
  const activeProjectId = projectDetails?.project.id ?? null;

  const handleTerminalJob = useCallback(
    async (projectId: string, job: RenderJob) => {
      try {
        const refreshed = await fetchProject(projectId);
        if (activeProjectIdRef.current !== projectId) return;

        setProjectDetails(refreshed);
        setActiveJob(job);

        if (job.status === "succeeded") {
          setCurrentTimeSec(0);
          setIsPlaying(false);

          if (job.kind === "export") {
            const exportIsCurrent = refreshed.latestJob?.id === job.id;
            setExportJob(exportIsCurrent ? job : null);
            if (!exportIsCurrent) {
              setEditError("This export is out of date because captions or the edit changed. Export again for the latest version.");
            }
            setInteractionState("completed");
            setHistory((prev) => [
              ...prev,
              {
                id: job.id,
                userText: "Export MP4",
                status: "completed",
                bullets: [exportIsCurrent ? "Exported faststart H.264/AAC MP4 ready for download." : "The edit changed during export. Export again to get the latest version."],
                revisionNumber: refreshed.project.activeRevisionNumber,
                timestamp: new Date().toISOString(),
              },
            ]);
            speakConcise(exportIsCurrent ? "Export ready for download." : "The edit changed. Export again for the latest version.");
          } else {
            setExportJob(null);
            setInteractionState("completed");
            setCommandText("");
            setTranscriptMeta(null);
            setPendingProposal(null);
            const bullets =
              job.operations.length > 0
                ? job.operations.map(formatOperationBullet)
                : [refreshed.activeRevision.summary];
            const userText =
              pendingCommandLabelRef.current ||
              job.commandText ||
              refreshed.activeRevision.summary;
            pendingCommandLabelRef.current = null;
            setHistory((prev) => [
              ...prev,
              {
                id: job.id,
                userText,
                status: "completed",
                bullets,
                revisionNumber: refreshed.activeRevision.revisionNumber,
                timestamp: new Date().toISOString(),
              },
            ]);
            speakConcise(bullets.join(" "));
          }
        } else if (job.status === "cancelled") {
          setActiveJob(null);
          setInteractionState("ready");
          pendingCommandLabelRef.current = null;
          setHistory((prev) => [
            ...prev,
            {
              id: job.id,
              userText: job.commandText || "Edit request",
              status: "clarification",
              message: "Render cancelled. Active revision preserved.",
              timestamp: new Date().toISOString(),
            },
          ]);
        } else if (job.status === "failed") {
          const errMsg =
            job.error ||
            "FFmpeg render failed. Previous valid revision was preserved.";
          setEditError(errMsg);
          setInteractionState("failed");
          const userText =
            pendingCommandLabelRef.current ||
            job.commandText ||
            "Edit request";
          pendingCommandLabelRef.current = null;
          setHistory((prev) => [
            ...prev,
            {
              id: job.id,
              userText,
              status: "failed",
              message: errMsg,
              timestamp: new Date().toISOString(),
            },
          ]);
        }
      } catch (err) {
        if (activeProjectIdRef.current !== projectId) return;
        setActiveJob(job);
        setEditError(
          err instanceof Error ? err.message : "Failed to refresh project after render.",
        );
        setInteractionState("failed");
      }
    },
    [speakConcise],
  );

  useEffect(() => {
    if (
      !activeJobId ||
      !activeProjectId ||
      (activeJobStatus !== "queued" && activeJobStatus !== "running")
    ) {
      return;
    }

    const projectId = activeProjectId;
    const jobId = activeJobId;
    let cancelled = false;
    let settled = false;

    const timer = setInterval(() => {
      if (cancelled || settled) return;
      void pollRenderJob(projectId, jobId)
        .then((res) => {
          if (cancelled || settled) return;

          if (res.job.status === "queued" || res.job.status === "running") {
            setActiveJob(res.job);
            return;
          }

          settled = true;
          clearInterval(timer);
          void handleTerminalJob(projectId, res.job);
        })
        .catch((err: unknown) => {
          if (cancelled || settled) return;
          setEditError(
            err instanceof Error ? err.message : "Failed to poll render status.",
          );
          setInteractionState("failed");
        });
    }, 450);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeJobId, activeJobStatus, activeProjectId, handleTerminalJob]);

  // Cleanup microphone & timers on unmount
  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const handleTogglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => undefined);
    } else {
      el.pause();
    }
  }, []);

  const handleSeekTo = useCallback((timeSec: number) => {
    const el = videoRef.current;
    if (!el) return;
    const clamped = Math.max(0, timeSec);
    el.currentTime = clamped;
    setCurrentTimeSec(clamped);
  }, []);

  async function handleUploadFile(file: File) {
    const maxUploadMb = health?.publicDemo?.enabled ? health.publicDemo.maxUploadMb : null;
    if (maxUploadMb && file.size > maxUploadMb * 1024 * 1024) {
      setUploadError(
        `File is ${(file.size / (1024 * 1024)).toFixed(1)} MB, exceeding the ${maxUploadMb} MB public demo limit.`,
      );
      return;
    }

    setIsUploading(true);
    setUploadError(null);
    setUploadSuccess(null);

    try {
      const created = await uploadVideo(file);
      setVideos((prev) => [created, ...prev]);
      setSelectedVideoId(created.id);
      setUploadSuccess(`Uploaded ${created.originalFilename}`);
      setShowHome(false);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to upload video.",
      );
    } finally {
      setIsUploading(false);
    }
  }

  async function handleTranscribeVideo() {
    if (!selectedVideo?.id || !selectedVideo.metadata.hasAudio) return;
    setIsTranscribingVideo(true);
    try {
      const res = await startVideoTranscription(selectedVideo.id);
      setVideoTranscript(res.transcript);
      if (res.transcript.status === "completed") {
        setIsTranscribingVideo(false);
        const deferred = deferredCommandRef.current;
        if (deferred) {
          deferredCommandRef.current = null;
          await runDeferredPlan(deferred.projectId, deferred.command, deferred.pacing);
        }
      } else if (res.transcript.status === "failed") {
        setIsTranscribingVideo(false);
        deferredCommandRef.current = null;
        setInteractionState("failed");
        setEditError(res.transcript.error || "Video transcription failed.");
      }
    } catch (err) {
      setIsTranscribingVideo(false);
      deferredCommandRef.current = null;
      setInteractionState("failed");
      setEditError(
        err instanceof Error ? err.message : "Failed to start video transcription.",
      );
    }
  }

  async function handleStartRecording() {
    setMicError(null);
    setEditError(null);

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setMicError(
        "Microphone recording is unavailable in this browser. Dictate with Wispr Flow or type your command below.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];

      const mimeCandidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ];
      const mimeType =
        mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      const sessionId = ++recordingSessionRef.current;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        if (recordingSessionRef.current !== sessionId) return;

        const blobType = recorder.mimeType || "audio/webm";
        const ext = blobType.includes("mp4")
          ? "m4a"
          : blobType.includes("ogg")
            ? "ogg"
            : "webm";
        const audioBlob = new Blob(audioChunksRef.current, { type: blobType });
        if (audioBlob.size === 0) {
          setMicError("No audio captured. Please speak again or use Wispr Flow.");
          setInteractionState("ready");
          return;
        }

        setInteractionState("transcribing");
        void transcribeAudio(audioBlob, `command.${ext}`)
          .then((result) => {
            if (recordingSessionRef.current !== sessionId) return;
            setTranscriptMeta(result);
            const recognized = result.text.trim();
            if (recognized) {
              setCommandText(recognized);
              setInteractionState("awaiting_confirmation");
            } else {
              setMicError(
                "No speech detected. Try speaking closer to the mic or type/dictate with Wispr Flow.",
              );
              setInteractionState("ready");
            }
          })
          .catch((err: unknown) => {
            if (recordingSessionRef.current !== sessionId) return;
            setMicError(
              err instanceof Error
                ? err.message
                : "Speech recognition unavailable. Use Wispr Flow or type your command.",
            );
            setInteractionState("ready");
          });
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingSeconds(0);
      setInteractionState("listening");
      const maxRecSec = health?.publicDemo?.enabled
        ? health.publicDemo.maxRecordingSec
        : null;
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((s) => {
          const next = s + 1;
          if (maxRecSec && next >= maxRecSec && recorder.state !== "inactive") {
            recorder.stop();
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setMicError(
          "Microphone permission was denied. Enable mic access in your browser, or dictate into the command box using Wispr Flow.",
        );
      } else {
        setMicError(
          err instanceof Error
            ? `Microphone error (${err.message}). Type or dictate with Wispr Flow instead.`
            : "Could not access microphone.",
        );
      }
      setInteractionState("ready");
    }
  }

  function handleStopRecording() {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
  }

  async function handleSubmitCommand(commandOverride?: string) {
    const trimmed = (commandOverride ?? commandText).trim();
    if (!projectDetails?.project.id || !trimmed || isRendering || isUpdatingAiConnection || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    if (commandOverride) setCommandText(trimmed);
    setEditError(null);
    setMicError(null);
    setPendingProposal(null);
    setInteractionState("planning");
    pendingCommandLabelRef.current = trimmed;

    try {
      const res = await applyProjectCommand(projectDetails.project.id, trimmed, pausePacing);
      if (res.undone) {
        setProjectDetails({
          project: res.project,
          revisions: res.revisions,
          activeRevision: res.activeRevision,
          latestJob: res.latestJob,
        });
        setExportJob(null);
        setCurrentTimeSec(0);
        setCommandText("");
        setTranscriptMeta(null);
        setInteractionState("completed");
        setHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}`,
            userText: trimmed,
            status: "completed",
            bullets: [
              `Restored Revision #${res.activeRevision.revisionNumber} (${res.activeRevision.summary}).`,
            ],
            revisionNumber: res.activeRevision.revisionNumber,
            timestamp: new Date().toISOString(),
          },
        ]);
      } else if (res.proposed) {
        if (
          res.plan.requiresTranscript &&
          selectedVideo?.id &&
          selectedVideo.metadata.hasAudio
        ) {
          deferredCommandRef.current = {
            projectId: projectDetails.project.id,
            command: trimmed,
            pacing: pausePacing,
          };
          setInteractionState("transcribing");
          await handleTranscribeVideo();
        } else {
          setPendingProposal({ commandText: trimmed, plan: res.plan });
          setInteractionState("awaiting_confirmation");
        }
      } else {
        setActiveJob(res.job);
        setInteractionState("rendering");
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "CLARIFICATION_NEEDED") {
        setInteractionState("clarification_required");
        setHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}`,
            userText: trimmed,
            status: "clarification",
            message: err.message,
            timestamp: new Date().toISOString(),
          },
        ]);
      } else {
        const msg =
          err instanceof Error ? err.message : "Failed to apply editing command.";
        setEditError(msg);
        setInteractionState("failed");
        setHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}`,
            userText: trimmed,
            status: "failed",
            message: msg,
            timestamp: new Date().toISOString(),
          },
        ]);
      }
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleSpeechCleanup() {
    if (!projectDetails || !selectedVideo?.metadata.hasAudio || submittingRef.current) return;
    const projectId = projectDetails.project.id;
    submittingRef.current = true;
    setEditError(null);
    try {
      if (cleanupPlan?.status === "proposal") {
        setPendingProposal({ commandText: SPEECH_CLEANUP_COMMAND, plan: cleanupPlan });
        setInteractionState("awaiting_confirmation");
      } else if (videoTranscript?.status === "completed") {
        await runDeferredPlan(projectId, SPEECH_CLEANUP_COMMAND, pausePacing);
      } else {
        deferredCommandRef.current = { projectId, command: SPEECH_CLEANUP_COMMAND, pacing: pausePacing };
        setInteractionState("transcribing");
        await handleTranscribeVideo();
      }
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleConfirmProposal() {
    if (!pendingProposal) return;
    const { commandText: label, plan } = pendingProposal;
    const operations = selectedReviewOperations(plan, pendingProposal.selection);
    if (!operations.length) return;
    setPendingProposal(null);
    await handleApplyOperations(operations, label, plan.baseRevisionNumber);
  }

  async function handleApplyOperations(ops: EditOperation[], label: string, expectedRevisionNumber?: number) {
    if (!projectDetails?.project.id || isRendering || submittingRef.current) return;

    submittingRef.current = true;
    setEditError(null);
    setPendingProposal(null);
    setInteractionState("rendering");
    pendingCommandLabelRef.current = label;

    try {
      const res = await applyProjectOperations(projectDetails.project.id, ops, label, expectedRevisionNumber);
      if (!res.undone && !res.proposed) {
        setActiveJob(res.job);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to apply operation.";
      setEditError(msg);
      setInteractionState("failed");
      setHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}`,
          userText: label,
          status: "failed",
          message: msg,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleUndo() {
    if (!projectDetails?.project.id || isRendering || submittingRef.current) return;
    submittingRef.current = true;
    setEditError(null);
    setPendingProposal(null);

    try {
      const updated = await undoProjectEdit(projectDetails.project.id);
      setProjectDetails(updated);
      setExportJob(null);
      setCurrentTimeSec(0);
      setInteractionState("completed");
      setHistory((prev) => [
        ...prev,
        {
          id: `undo-${Date.now()}`,
          userText: "Undo last edit",
          status: "completed",
          bullets: [
            `Restored Revision #${updated.activeRevision.revisionNumber} (${updated.activeRevision.summary}).`,
          ],
          revisionNumber: updated.activeRevision.revisionNumber,
          timestamp: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to undo.");
      setInteractionState("failed");
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleExport() {
    if (!projectDetails?.project.id || isRendering || isSavingCaption || isEditingCaption || submittingRef.current) return;
    submittingRef.current = true;
    setEditError(null);
    setInteractionState("rendering");

    try {
      if (includeCaptions && !captionSrt) throw new Error("Captions are unavailable for this edit. Open Captions to review them before exporting.");
      const res = await startProjectExport(projectDetails.project.id, includeCaptions);
      setExportJob(null);
      setActiveJob(res.job);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to export MP4.");
      setInteractionState("failed");
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleCancelJob() {
    if (!projectDetails?.project.id || !activeJob?.id) return;
    try {
      const res = await cancelRenderJob(projectDetails.project.id, activeJob.id);
      if (res.project && res.activeRevision) {
        const refreshed = await fetchProject(projectDetails.project.id);
        setProjectDetails(refreshed);
      }
      setActiveJob(null);
      setInteractionState("ready");
      pendingCommandLabelRef.current = null;
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Failed to cancel active job.",
      );
    }
  }

  const playerMediaSrc = activeRevision
    ? getVideoMediaUrl(activeRevision.previewMediaUrl)
    : selectedVideo
      ? getVideoMediaUrl(selectedVideo.mediaUrl)
      : null;

  const correctionsReady = Boolean(captionData && captionData.projectId === captionProjectId && !captionData.error);
  const captionCues = useMemo(() => {
    if (!projectDetails || !captionData || !correctionsReady || videoTranscript?.status !== "completed" || videoTranscript.videoId !== projectDetails.project.sourceVideoId) return [];
    return buildRevisionCaptionCues(videoTranscript, projectDetails.activeRevision.timelineMap, captionData.corrections);
  }, [projectDetails, videoTranscript, captionData, correctionsReady]);
  const captionSrt = useMemo(() => {
    if (!projectDetails || !captionData || !correctionsReady || videoTranscript?.status !== "completed" || videoTranscript.videoId !== projectDetails.project.sourceVideoId) return "";
    return buildRevisionSrt(videoTranscript, projectDetails.activeRevision.timelineMap, captionData.corrections);
  }, [projectDetails, videoTranscript, captionData, correctionsReady]);

  const currentCaptionTranscript = videoTranscript?.videoId === projectDetails?.project.sourceVideoId ? videoTranscript : null;
  const captionStatus = captionData?.projectId !== captionProjectId ? "loading" : captionData?.error ? "load_error" : isTranscribingVideo ? "processing" : currentCaptionTranscript?.status === "failed" ? "failed" : currentCaptionTranscript?.status === "completed" ? (captionSrt ? "available" : "empty") : "ready";

  async function handleSaveCaption(correction: CaptionCorrection) {
    if (!captionProjectId) throw new Error("Open a project first.");
    setIsSavingCaption(true);
    try {
      const saved = await saveCaptionCorrection(captionProjectId, correction);
      setCaptionData((previous) => previous?.projectId === captionProjectId ? { ...previous, corrections: [...previous.corrections.filter((item) => item.segmentIndex !== saved.segmentIndex || item.wordIndex !== saved.wordIndex), saved] } : previous);
      setExportJob(null);
    } finally { setIsSavingCaption(false); }
  }

  async function handleAiConnectionChange(provider: ProjectAiProvider) {
    if (!captionProjectId || isUpdatingAiConnection) return;
    const projectId = captionProjectId;
    setIsUpdatingAiConnection(true);
    try {
      const connection = await setProjectAiConnection(projectId, provider);
      setAiConnectionData((previous) => previous?.projectId === projectId ? { projectId, connection, error: null } : previous);
    } catch (error) {
      setAiConnectionData((previous) => previous?.projectId === projectId ? { ...previous, error: error instanceof Error ? error.message : "Could not update AI connection." } : previous);
    } finally { setIsUpdatingAiConnection(false); }
  }

  async function handleReviewExternalPlan(input: unknown) {
    const projectId = projectDetails?.project.id;
    if (!projectId || isRendering || submittingRef.current || pendingProposal) throw new Error("Finish the current action before reviewing a plan.");
    submittingRef.current = true;
    setInteractionState("planning");
    try {
      const plan = await reviewExternalPlan(projectId, input);
      if (activeProjectIdRef.current !== projectId) throw new Error("The project changed. Open it again to review this plan.");
      setPendingProposal({ commandText: "External AI plan", plan });
      setInteractionState("awaiting_confirmation");
    } catch (error) {
      if (activeProjectIdRef.current === projectId) setInteractionState("ready");
      throw error;
    } finally { submittingRef.current = false; }
  }

  function downloadCaptions() {
    if (!captionSrt || !projectDetails) return;
    const url = URL.createObjectURL(new Blob([captionSrt], { type: "application/x-subrip;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${projectDetails.project.sourceVideo.originalFilename.replace(/\.[^.]+$/, "") || "bolcut"}-captions.srt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className={`studio-app ${showHome ? "is-home" : ""} flex h-screen w-screen flex-col overflow-hidden bg-[#F8F9FC] text-[#24232B]`}>
      <TopBar
        projectDetails={showHome ? null : projectDetails}
        onHome={() => { setIsEditingCaption(false); setShowHome(true); }}
        isRendering={isRendering}
        isPlanning={isPlanning}
        isTranscribingVideo={isTranscribingVideo}
        activeJob={activeJob}
        exportJob={exportJob}
        health={health}
        healthError={healthError}
        isLoadingHealth={isLoadingHealth}
        onRefreshHealth={() => void refreshHealthAndVideos()}
        onUndo={() => void handleUndo()}
        onExport={() => void handleExport()}
        onCancelJob={() => void handleCancelJob()}
        includeCaptions={includeCaptions}
        isSavingCaption={isSavingCaption}
        isEditingCaption={isEditingCaption}
        aiProvider={aiConnectionData?.connection?.provider}
        aiAvailable={aiConnectionData?.connection?.provider === "claude" ? aiConnectionData.connection.claudeAvailable : aiConnectionData?.connection?.openrouterAvailable}
      />

      {showHome ? (
        <StudioHome videos={videos} isUploading={isUploading} uploadError={uploadError} onUpload={(file) => void handleUploadFile(file)} onOpen={(id) => { setSelectedVideoId(id); setShowHome(false); }} />
      ) : (
      <div className="studio-workspace flex min-h-0 flex-1 overflow-hidden">
        <LeftToolRail
          activeTab={activeTab}
          panelOpen={panelOpen}
          onSelectTab={(tab) => {
            setActiveTab(tab);
            setPanelOpen(true);
          }}
          onTogglePanel={() => setPanelOpen((o) => !o)}
          videos={videos}
          selectedVideo={selectedVideo}
          onSelectVideo={(id) => setSelectedVideoId(id)}
          onUploadFile={(file) => void handleUploadFile(file)}
          isUploading={isUploading}
          uploadError={uploadError}
          uploadSuccess={uploadSuccess}
          projectDetails={projectDetails}
          activeMetadata={activeMetadata}
          isRendering={isRendering || isLoadingProject || isSavingCaption || isEditingCaption || isPlanning || isTranscribingVideo}
          onApplyOperations={(ops, label) => {
            if (ops.some((op) => op.type === "remove_silence")) void handleSubmitCommand("Remove unnecessary pauses");
            else void handleApplyOperations(ops, label);
          }}
          onUndo={() => void handleUndo()}
          captionStatus={captionStatus}
          onTranscribeCaptions={() => void handleTranscribeVideo()}
          onDownloadCaptions={downloadCaptions}
          includeCaptions={includeCaptions}
          onIncludeCaptionsChange={setIncludeCaptions}
          aiConnection={aiConnectionData && aiConnectionData.projectId === captionProjectId ? aiConnectionData.connection : null}
          aiConnectionError={aiConnectionData && aiConnectionData.projectId === captionProjectId ? aiConnectionData.error : null}
          isUpdatingAiConnection={isUpdatingAiConnection}
          onChangeAiConnection={(provider) => void handleAiConnectionChange(provider)}
          onReviewExternalPlan={handleReviewExternalPlan}
          hasPendingProposal={Boolean(pendingProposal)}
        />

        <main className="studio-main flex min-w-0 flex-1 flex-col overflow-hidden">
          <VideoPreview
            key={projectDetails?.project.id}
            videoRef={videoRef}
            mediaSrc={playerMediaSrc}
            metadata={activeMetadata}
            currentTimeSec={currentTimeSec}
            isPlaying={isPlaying}
            isLoadingProject={isLoadingProject}
            isRendering={isRendering}
            renderProgressPct={activeJob?.progressPct}
            renderProgressStage={activeJob?.progressStage}
            isUploading={isUploading}
            errorMessage={editError}
            onTogglePlay={handleTogglePlay}
            onTimeUpdate={setCurrentTimeSec}
            captionCues={captionCues}
            onSaveCaption={handleSaveCaption}
            onCaptionEditingChange={setIsEditingCaption}
            onPlayStateChange={setIsPlaying}
            onSelectAspectRatio={(ratio: AspectRatio) =>
              void handleApplyOperations(
                [{ type: "set_aspect_ratio", aspectRatio: ratio, framing: "crop" }],
                `Set aspect ratio ${ratio}`,
              )
            }
            onUploadFile={(file) => void handleUploadFile(file)}
          />

          <Timeline
            activeRevision={activeRevision}
            currentTimeSec={currentTimeSec}
            isPlaying={isPlaying}
            onTogglePlay={handleTogglePlay}
            onSeekTo={handleSeekTo}
          />
        </main>

        <VoiceAssistantPanel
          projectId={projectDetails?.project.id}
          onPausePreview={() => videoRef.current?.pause()}
          hasProject={Boolean(projectDetails)}
          hasAudio={Boolean(activeMetadata?.hasAudio)}
          durationSec={activeMetadata?.durationSec ?? null}
          plannerMode={health?.planner}
          videoTranscript={videoTranscript}
          isTranscribingVideo={isTranscribingVideo}
          isUpdatingAiConnection={isUpdatingAiConnection}
          interactionState={interactionState}
          recordingSeconds={recordingSeconds}
          maxRecordingSec={
            health?.publicDemo?.enabled ? health.publicDemo.maxRecordingSec : null
          }
          commandText={commandText}
          pausePacing={pausePacing}
          onPausePacingChange={setPausePacing}
          onCommandTextChange={(val) => {
            setCommandText(val);
            if (val.trim() && interactionState !== "listening") {
              setInteractionState("awaiting_confirmation");
            } else if (!val.trim() && interactionState === "awaiting_confirmation") {
              setInteractionState("ready");
            }
          }}
          transcriptMeta={transcriptMeta}
          micError={micError}
          history={history}
          pendingProposal={pendingProposal}
          spokenFeedbackEnabled={spokenFeedbackEnabled}
          onToggleSpokenFeedback={() => setSpokenFeedbackEnabled((s) => !s)}
          onStartRecording={() => void handleStartRecording()}
          onStopRecording={handleStopRecording}
          onSubmitCommand={() => void handleSubmitCommand()}
          onConfirmProposal={() => void handleConfirmProposal()}
          cleanupCount={cleanupPlan?.proposedCuts?.length}
          onSpeechCleanup={() => void handleSpeechCleanup()}
          onSelectCut={(key, selected) => setPendingProposal((prev) => prev && ({
            ...prev, selection: { ...prev.selection, [key]: selected },
          }))}
          onReviewCut={(startMs) => {
            handleSeekTo(Math.max(0, startMs / 1000 - 1));
            void videoRef.current?.play().catch(() => setEditError("Press Play to listen to this section."));
          }}
          onCancelProposal={() => {
            setPendingProposal(null);
            setInteractionState("ready");
          }}
          onClearCommand={() => {
            setCommandText("");
            setTranscriptMeta(null);
            setPendingProposal(null);
            setInteractionState("ready");
          }}
          onPickSuggestion={(text) => {
            setCommandText(text);
            setEditError(null);
            setPendingProposal(null);
            setInteractionState("awaiting_confirmation");
            document.getElementById("edit-command")?.focus();
          }}
          onTranscribeVideo={() => void handleTranscribeVideo()}
        />
      </div>
      )}
    </div>
  );
}
