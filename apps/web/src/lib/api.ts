import type {
  ApiError,
  CommandPlanResult,
  EditOperation,
  HealthResponse,
  Project,
  ProjectDetailsResponse,
  ProjectRevision,
  RenderJob,
  TranscriptResponse,
  VideoAsset,
  VideoListResponse,
  VideoTranscript,
  VideoUploadResponse,
  CaptionCorrection,
} from "@bolcut/shared";

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (configured === "same-origin" || configured === "") {
    return "";
  }
  if (process.env.NEXT_PUBLIC_DEMO_MODE === "true" && !configured) {
    return "";
  }
  return (configured || "http://localhost:4000").replace(/\/$/, "");
}

function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    credentials: "include",
  });
}

export function getVideoMediaUrl(mediaUrl: string): string {
  if (mediaUrl.startsWith("http://") || mediaUrl.startsWith("https://")) {
    return mediaUrl;
  }
  return `${getApiBaseUrl()}${mediaUrl}`;
}

export class ApiRequestError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly plan?: CommandPlanResult;

  constructor(
    message: string,
    code: string,
    status: number,
    plan?: CommandPlanResult,
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.code = code;
    this.status = status;
    this.plan = plan;
  }
}

async function parseErrorResponse(res: Response, fallback: string): Promise<ApiRequestError> {
  const body = (await res.json().catch(() => null)) as
    | (ApiError & { plan?: CommandPlanResult })
    | null;
  return new ApiRequestError(
    body?.error?.message || fallback,
    body?.error?.code || `HTTP_${res.status}`,
    res.status,
    body?.plan,
  );
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await apiFetch("/health", {
    cache: "no-store",
  });
  return (await res.json()) as HealthResponse;
}

export async function fetchCaptionCorrections(projectId: string): Promise<CaptionCorrection[]> {
  const res = await apiFetch(`/api/projects/${projectId}/captions`, { cache: "no-store" });
  if (!res.ok) throw await parseErrorResponse(res, "Could not load caption corrections.");
  return ((await res.json()) as { corrections: CaptionCorrection[] }).corrections;
}

export type ProjectAiProvider = "local" | "claude" | "openrouter-free" | "nemotron-free";
export interface ProjectAiConnection { provider: ProjectAiProvider; claudeAvailable: boolean; openrouterAvailable: boolean }
export async function fetchProjectAiConnection(projectId: string): Promise<ProjectAiConnection> {
  const res = await apiFetch(`/api/projects/${projectId}/ai-connection`, { cache: "no-store" });
  if (!res.ok) throw await parseErrorResponse(res, "Could not load AI connection.");
  return (await res.json()) as ProjectAiConnection;
}

export async function setProjectAiConnection(projectId: string, provider: ProjectAiProvider): Promise<ProjectAiConnection> {
  const res = await apiFetch(`/api/projects/${projectId}/ai-connection`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, consent: provider !== "local" }) });
  if (!res.ok) throw await parseErrorResponse(res, "Could not update AI connection.");
  return (await res.json()) as ProjectAiConnection;
}

export async function saveCaptionCorrection(projectId: string, correction: CaptionCorrection): Promise<CaptionCorrection> {
  const res = await apiFetch(`/api/projects/${projectId}/captions`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(correction) });
  if (!res.ok) throw await parseErrorResponse(res, "Could not save caption correction.");
  return ((await res.json()) as { correction: CaptionCorrection }).correction;
}

export async function fetchVideos(): Promise<VideoAsset[]> {
  const res = await apiFetch("/api/videos", {
    cache: "no-store",
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, `Failed to fetch videos (HTTP ${res.status})`);
  }
  const data = (await res.json()) as VideoListResponse;
  return data.videos;
}

export async function uploadVideo(file: File): Promise<VideoAsset> {
  const formData = new FormData();
  formData.append("file", file);

  const res = await apiFetch("/api/videos", {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, `Upload failed with status ${res.status}`);
  }

  const data = (await res.json()) as VideoUploadResponse;
  return data.video;
}

export async function createOrLoadProject(videoId: string): Promise<ProjectDetailsResponse> {
  const res = await apiFetch("/api/projects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ videoId }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to load editing project.");
  }

  return (await res.json()) as ProjectDetailsResponse;
}

export async function fetchProject(projectId: string): Promise<ProjectDetailsResponse> {
  const res = await apiFetch(`/api/projects/${projectId}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to fetch project details.");
  }
  return (await res.json()) as ProjectDetailsResponse;
}

export async function transcribeAudio(
  audioBlob: Blob,
  filename = "voice-command.webm",
): Promise<TranscriptResponse> {
  const formData = new FormData();
  formData.append("file", audioBlob, filename);

  const res = await apiFetch("/api/speech/transcribe", {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to transcribe speech.");
  }

  return (await res.json()) as TranscriptResponse;
}

export type ApplyCommandResponse =
  | ({ undone: true; proposed?: false } & ProjectDetailsResponse)
  | { undone?: false; proposed: true; plan: CommandPlanResult }
  | { undone?: false; proposed?: false; job: RenderJob; project: Project };

export async function startVideoTranscription(
  videoId: string,
): Promise<{ cached: boolean; transcript: VideoTranscript }> {
  const res = await apiFetch(`/api/videos/${videoId}/transcribe`, {
    method: "POST",
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to start video transcription.");
  }
  return (await res.json()) as { cached: boolean; transcript: VideoTranscript };
}

export async function fetchVideoTranscript(
  videoId: string,
): Promise<{ videoId: string; transcript: VideoTranscript }> {
  const res = await apiFetch(`/api/videos/${videoId}/transcript`, {
    cache: "no-store",
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to fetch video transcript.");
  }
  return (await res.json()) as { videoId: string; transcript: VideoTranscript };
}

export type PausePacing = "tight" | "balanced" | "relaxed";

export async function planProjectCommand(
  projectId: string,
  command: string,
  pacing?: PausePacing,
): Promise<CommandPlanResult> {
  const res = await apiFetch(`/api/projects/${projectId}/plan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command, pacing }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to plan editing command.");
  }

  return (await res.json()) as CommandPlanResult;
}

export async function fetchCutAudition(projectId: string, revision: number, startMs: number, endMs: number, signal: AbortSignal) {
  const response = await apiFetch(`/api/projects/${projectId}/cut-audition`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision, startMs, endMs }), signal,
  });
  if (!response.ok) throw await parseErrorResponse(response, "Could not preview this join.");
  return response.blob();
}

export async function reviewExternalPlan(projectId: string, input: unknown): Promise<CommandPlanResult> {
  const res = await apiFetch(`/api/projects/${projectId}/external-plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  if (!res.ok) throw await parseErrorResponse(res, "Could not review this edit plan.");
  return (await res.json()) as CommandPlanResult;
}

export async function applyProjectCommand(
  projectId: string,
  command: string,
  pacing?: PausePacing,
): Promise<ApplyCommandResponse> {
  const res = await apiFetch(`/api/projects/${projectId}/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command, pacing }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to apply editing command.");
  }

  return (await res.json()) as ApplyCommandResponse;
}

export async function applyProjectOperations(
  projectId: string,
  operations: EditOperation[],
  command?: string,
  expectedRevisionNumber?: number,
): Promise<ApplyCommandResponse> {
  const res = await apiFetch(`/api/projects/${projectId}/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ operations, command, expectedRevisionNumber }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to apply editing operations.");
  }

  return (await res.json()) as ApplyCommandResponse;
}

export async function undoProjectEdit(projectId: string): Promise<ProjectDetailsResponse> {
  const res = await apiFetch(`/api/projects/${projectId}/undo`, {
    method: "POST",
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to undo last edit.");
  }

  return (await res.json()) as ProjectDetailsResponse;
}

export async function startProjectExport(
  projectId: string,
  includeCaptions = false,
): Promise<{ job: RenderJob; project: Project }> {
  const res = await apiFetch(`/api/projects/${projectId}/export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ includeCaptions }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to start MP4 export.");
  }

  return (await res.json()) as { job: RenderJob; project: Project };
}

export async function pollRenderJob(
  projectId: string,
  jobId: string,
): Promise<{
  job: RenderJob;
  project: Project | null;
  activeRevision: ProjectRevision | null;
}> {
  const res = await apiFetch(`/api/projects/${projectId}/jobs/${jobId}`, {
    cache: "no-store",
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to check render job status.");
  }

  return (await res.json()) as {
    job: RenderJob;
    project: Project | null;
    activeRevision: ProjectRevision | null;
  };
}

export async function cancelRenderJob(
  projectId: string,
  jobId: string,
): Promise<{
  job: RenderJob;
  project: Project | null;
  activeRevision: ProjectRevision | null;
}> {
  const res = await apiFetch(`/api/projects/${projectId}/jobs/${jobId}/cancel`, {
    method: "POST",
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, "Failed to cancel render job.");
  }

  return (await res.json()) as {
    job: RenderJob;
    project: Project | null;
    activeRevision: ProjectRevision | null;
  };
}
