# AI editing workspace

Build a creator-directed studio where assistants propose edits to the active revision, creators review playable previews, and BolCut renders and exports approved results. Voice dictation uses the existing editable command field.

## Current capabilities

Server-configured Claude and OpenRouter are optional and require project consent. An external assistant can produce a typed JSON plan for manual import and review. Cuts, trims, audio processing, zoom and aspect ratios are supported. Asset placement, multiple tracks, animation and a direct assistant connection require further implementation.

## Delivery order

1. Improve the existing assistant handoff and test plan import, revision checks, review, render, undo and export on a real recording.
2. Add project-scoped media assets, thumbnails and typed video, audio, image and text tracks. Implement cutaways and overlays with matching preview and export. Test project ownership, undo and sync.
3. Add bounded animation primitives and direct controls, with playable previews and consistent render timing. Protect narration through cutaways.
4. Expose a remote MCP server with project-scoped, revocable authorization. Provide concise project metadata, transcript windows, asset metadata and proposal tools. Require review before edits are applied. Test isolation, stale revisions, retries and revoked access.
5. Support user-provided provider credentials with encrypted server-side storage, revocation, per-project sharing consent and cost visibility. Establish durable ownership without forcing a conventional login flow.
6. Evaluate Composio for optional asset sources after identity and asset contracts exist. Its project key stays server-side. The documented Anthropic integration also requires an Anthropic API key. Validate subscriptions and authentication with each provider rather than assuming a Composio key grants model access.
7. Add durable object storage, queue and scalable workers. Benchmark cold starts, cost per minute, concurrency and recovery before migrating the live deployment.

## Test plan

Run workspace build, typecheck and tests. Exercise a real project through upload, speech analysis, external plan review, preview, render, undo and export. Check invalid and stale plans, session isolation, desktop and mobile layouts, and decoded output sync. Test asset retiming, media ownership, provider consent, retries and worker recovery as those capabilities are added.
