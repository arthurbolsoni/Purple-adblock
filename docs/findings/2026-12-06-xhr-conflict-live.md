# No `conflict what=xhr` at a page's first load with T-844's check, on twitch.tv

Date: 2026-12-06. Firefox 161.0 (Linux), the build of the commit with T-844 (2.8.1 and T-846), Purple alone. Probe:
[`logged_in_backups_probe.py`](probes/logged_in_backups_probe.py), part `conflict`: each channel opened as a new page (a
first load), 25 s later the diagnostic log's `load`, `conflict` and `token` entries and the source of `window.fetch` and
`XMLHttpRequest.prototype.open` read in the page.

```
python docs/findings/probes/logged_in_backups_probe.py conflict <6 channels> --profile login-copy --out ~/purple-recordings/2026-12-06-t844-live
python docs/findings/probes/logged_in_backups_probe.py conflict <6 channels> --profile temp --out ~/purple-recordings/2026-12-06-t844-live
```

Recordings in `~/purple-recordings/2026-12-06-t844-live/conflict.jsonl`.

## Result

6 live channels from the top of the directory, each loaded on a copy of the logged-in test profile and on a new
temporary profile: 12 first loads, each with its `load` line and the worker injected.

- `XMLHttpRequest.prototype.open` was twitch.tv's own wrapper at all 12 (minified, not native, not Purple's hook);
  `window.fetch` was Purple's hook.
- No `conflict` line at any of the 12.
- The `conflict` part does not read whether each page was logged in; the profile the copy came from had the
  `auth-token` cookie.
- 2.8.1 was not run on these channels: whether it wrote the line on this profile at these loads is not measured here.
  The line comes from the logs of #113 with 2.8.1 (T-844).
