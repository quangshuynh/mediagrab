# Working on MediaGrab

Follow the [contribution rules](CONTRIBUTING.md), [security policy](SECURITY.md) and [privacy policy](PRIVACY.md). Preserve click-to-download, optional site access and local processing. Use synthetic fixtures and respect media access restrictions.

Pick the relevant entry in the [agent task guide](docs/agent-workflow.md). When you start work in an area that is new to this session, run `contextpilot route "<the task in a few words>"` once. If it lists route names, run it again with the one that fits. Skip it for small edits, and continue without it if it is unavailable. Run the focused check while working, then `npm run check` before review. For browser changes, use the affected local Playwright fixture.

Keep updates to 1–2 sentences. Read relevant sections, use deterministic checks where sufficient and show failures first. Match reasoning to risk and keep delegated tasks bounded. Use the guide for reports and handoffs.
