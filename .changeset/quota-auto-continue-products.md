---
'@moonshot-ai/kimi-code': minor
'kimi-code-app': minor
---

Add the experimental auto-continue-after-quota-reset setting: when a request fails because the plan quota is used up, Kimi Code waits for the quota window to reset and continues the interrupted turn automatically, and the failed-turn card shows when the continuation will happen. Enable it in Settings → Lab → Experimental, with `quota_auto_continue = true` under `[experimental.cli]` or `[experimental.desktop]` in `config.toml`, or with `KIMI_CODE_EXPERIMENTAL_QUOTA_AUTO_CONTINUE`.
