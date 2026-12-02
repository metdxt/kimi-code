---
'@moonshot-ai/agent-core-v2': minor
---

Add an experimental quota-reset auto-continue service: when a main-agent turn fails because the managed plan quota is exhausted, it reads the exhausted window's reset time from the managed usage endpoint, keeps the session retained, and continues the interrupted turn once the window resets. It is gated by the `quota_auto_continue` experimental flag, cancels on any new turn or disposal, and never re-arms for a reset time that did not advance. Arms publish a `quota.auto_continue.scheduled` agent event with the scheduled continuation time.
