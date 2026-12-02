---
'@moonshot-ai/kap-server': patch
---

Forward the engine's `quota.auto_continue.scheduled` agent event to conversation subscribers as an info notice whose detail carries the scheduled continuation time, so clients can show when an interrupted turn will resume after the quota window resets.
