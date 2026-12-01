# ONEX Security Model

ONEX renders **untrusted documents on servers** by design. Security is not an
option flag — it is the default posture.

## Defaults (fail-closed)

| Control | Default |
| --- | --- |
| Local file access (`file://`, paths) | **denied** |
| URL schemes | `https:` and `http:` only |
| Private networks (SSRF) | **blocked** — loopback, 10/8, 172.16/12, 192.168/16, 169.254/16 (cloud metadata), `::1`, `0.0.0.0`, `localhost` |
| Input size | 10 MiB |
| Page count | 1000 |
| Render timeout | 30 s |
| Concurrency per engine | 4 |
| Browser sandbox | **never disabled** — ONEX refuses `--no-sandbox`, `--disable-web-security`, `--remote-debugging-port` and friends at launch |

## Defense in depth

1. **Launch-time switch denylist** — unsafe Chromium flags throw `SecurityError`.
2. **Request routing** — every network request the page makes passes the same
   URL policy (scheme, host allow/deny, private network block).
3. **Path containment** — `checkFilePath` resolves `..` and requires paths to
   sit inside caller-designated trusted roots.
4. **Resource cleanup** — pages close in `finally`; engines close
   idempotently; nothing survives `engine.close()`.

## Error codes

`ONEX_SECURITY`, `ONEX_INVALID_URL`, `ONEX_FILE_ACCESS_DISABLED`,
`ONEX_PATH_TRAVERSAL`, `ONEX_SCHEME_BLOCKED`, `ONEX_HOST_BLOCKED`,
`ONEX_HOST_NOT_ALLOWED`, `ONEX_PRIVATE_NETWORK`, `ONEX_INPUT_TOO_LARGE`,
`ONEX_TOO_MANY_PAGES`, `ONEX_UNSAFE_BROWSER_ARG`.

## Enabling file access deliberately

```ts
const engine = await ONEX.launch({
  security: { allowFileAccess: true, fileAccessRoot: "/srv/documents" },
});
```

`fileAccessRoot` confines all file loads to one directory tree.
