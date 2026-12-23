# Amazfit Balance (Zepp OS 4.0 / API Level 3.6) Audio Hardware Notes

Verified on physical **Amazfit Balance** (Zepp OS 4.0, SW `3.28.90.1`, API Level `3.6`) via `watch-app/utils/media.js`.

## 1. Golden Rules for Crash-Free `@zos/media` Playback & Recording

1. **NEVER call `stop()`, `release()`, `setSource()`, or `prepare()` synchronously inside `PREPARE` or `COMPLETE` callbacks.**
   - Calling `stop()` or `release()` synchronously inside a Player event callback crashes the native media thread and triggers a watch freeze/reboot — **even when `PREPARE` returns `false` and no audio was played**.
   - Always defer cleanup outside the callback using `setTimeout(() => { ... }, 0)`.
   - Calling `player.start()` inside `PREPARE(true)` is safe.

2. **NEVER double-release (`stop()` + `release()` twice) on `EXIT` / `onDestroy()`.**
   - Once `finishPlayback()` calls `player.stop()` and `player.release()` after `COMPLETE` (or `PREPARE(false)`), track a `playerNeedsRelease` boolean flag.
   - On `EXIT` (`home()`), `NEW`, or `onDestroy()`, **only** call `stop()` + `release()` if playback is still actively running (`isPlaying && playerNeedsRelease`). Calling `release()` a second time on an already-released Player causes a native crash & reboot on app exit.

3. **Keep ONE shared `id.PLAYER` and ONE shared `id.RECORDER` in `getApp().globalData`.**
   - Register `PREPARE` and `COMPLETE` listeners **once** when creating the singleton `Player`, and forward events to the current page via a swappable callback object (`detachPlayerCallbacks()` in `onDestroy()`).
   - Do **not** destroy `Player` when starting `Recorder` (re-creating `id.PLAYER` after `id.RECORDER` on Balance returns `null`). Just ensure playback is stopped before recording and recording is stopped before playing.
   - When switching directly from one active playback to another, wait `400ms` (`SWITCH_WAIT_MS`) after stopping before calling `setSource()` + `prepare()`.

4. **Check handle liveness across page transitions (`replace()`).**
   - Validate kept `Player` / `Recorder` handles with `typeof handle.getStatus() === 'number'` before reuse; only re-create if the handle went stale.

## 2. Supported Audio Formats & Permissions

- **Microphone permission:** Requires `"device:os.mic"` in `watch-app/app.json` (plus runtime `queryPermission` / `requestPermission`).
- **Recorder output (`codec.OPUS`):** Writes raw `opus_demo` length-prefixed packets (`[uint32BE len][uint32BE finalRange][payload]`, TOC `0x48` = 16 kHz SILK wideband mono) to `data://`. Always `rmSync` the target file before `recorder.start()` or Zepp OS appends to the old file. Wait ~250ms after `recorder.stop()` before reading the file.
- **Player input (`player.source.FILE`):** Supports **MP3** (e.g., 44.1 kHz mono 64 kbps CBR with `-write_xing 0 -id3v2_version 0 -write_id3v1 0`) and **watch-recorded OPUS**. Raw uncompressed **WAV** (`pcm_s16le`) is **not** supported by `id.PLAYER` (`PREPARE` returns `false`; the built-in Voice Memo app is a native C++ system app).
- **Bundled audio assets:** For target `"balance"` (`configVersion: "v3"`), non-image assets must live under `watch-app/assets/balance/raw/<file>` and be referenced as `'raw/<file>'`. Downloaded/written files live in `/data` and are referenced as `'data://<file>'`.
- **Clean app exit:** Use `home()` from `@zos/router` (not `exit()` from `@zos/app`).
