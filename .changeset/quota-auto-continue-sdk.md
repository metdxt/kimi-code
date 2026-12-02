---
'@moonshot-ai/kimi-code-sdk': patch
---

Drop the new `quota.auto_continue.scheduled` agent event from the v1 SDK event stream, keeping the closed v1 event union unchanged while the engine publishes the event for first-party hosts.
