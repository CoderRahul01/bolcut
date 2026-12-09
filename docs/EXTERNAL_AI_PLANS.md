# External AI edit plans

BolCut can review a JSON plan produced by a separate assistant or CLI. Open the project, choose **AI → Import a plan from another AI**, and give the tool the current revision number and the instructions below. Paste its JSON into BolCut and choose **Review external plan**. Review every operation and each cut before applying it.

No video, audio, or transcript is sent by this import feature. If you provide project details or footage to an outside tool yourself, that tool's privacy and billing rules apply. This is a manual bridge, not an MCP server or a direct ChatGPT/Codex connector.

All timestamps are integer milliseconds on the current edited revision. The plan must name the exact `baseRevisionNumber` shown in the panel. Up to 100 operations are accepted. Example:

```json
{
  "baseRevisionNumber": 0,
  "explanation": "Tighten the opening and balance the voice.",
  "operations": [
    { "type": "cut_segment", "startMs": 1000, "endMs": 1500 },
    { "type": "normalize_audio", "targetLufs": -16 }
  ]
}
```

Supported operations are `cut_segment` (`startMs`, `endMs`), `trim_start` and `trim_end` (`durationMs`), `normalize_audio` (`targetLufs`), `reduce_noise` (`strength`: `light`, `medium`, `strong`), `zoom` (`startMs`, `endMs`, `scale`), and `set_aspect_ratio` (`aspectRatio`: `16:9`, `9:16`, or `1:1`; `framing`: `crop` or `pad`). Cuts must be explicit ranges. Automatic silence removal, undo, effects, captions, shell commands and arbitrary FFmpeg filters are not accepted in imported plans.

For a custom client, `POST /api/projects/{projectId}/external-plan` accepts the same JSON and returns a validated proposal. It does not queue a render or save a proposal to the editor. Use the editor's import flow to review and apply it. A plan for an older revision is rejected; if the project changes after review, application is rejected and a new plan is needed. All routes retain the existing project/session ownership checks.

## Optional server-configured OpenRouter

For local Docker use, the server operator can put `OPENROUTER_API_KEY` in the project's ignored `.env` file, or provide it through their normal secret manager, then recreate the API container. Do not commit the key or paste it into an edit plan. The AI panel only reports whether a key is configured; it never returns the key to the browser. Each project still starts local and requires its creator's explicit consent before any planning context is sent.

The free router can select different model providers. The Nemotron option uses a specific free model. Both set zero provider price ceilings and do not fall back to a paid model. Free endpoints can be unavailable or rate limited, and provider data policies apply. The local planner is the fallback. Anthropic/Claude remains a separate, potentially paid opt-in.
