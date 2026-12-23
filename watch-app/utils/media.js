import { create, id, codec } from '@zos/media'
import { rmSync } from '@zos/fs'
import { queryPermission, requestPermission } from '@zos/app'

const SWITCH_WAIT_MS = 400

function getStore() {
  const app = getApp()
  if (!app.globalData) app.globalData = {}
  if (!app.globalData._aetherMedia) {
    app.globalData._aetherMedia = {
      player: null,
      recorder: null,
      playerCallbacks: null,
      isPlaying: false,
      playerNeedsRelease: false,
      isRecording: false,
    }
  }
  return app.globalData._aetherMedia
}

function finishPlayback(completed) {
  const store = getStore()
  store.isPlaying = false

  // Balance rule: stop() + release() ONLY once, ALWAYS outside event callbacks.
  if (store.player && store.playerNeedsRelease) {
    store.playerNeedsRelease = false
    try {
      store.player.stop()
    } catch (e) {}
    try {
      if (typeof store.player.release === 'function') store.player.release()
    } catch (e) {}
  }

  const cb = store.playerCallbacks
  store.playerCallbacks = null
  if (cb) {
    if (completed && typeof cb.onComplete === 'function') cb.onComplete()
    else if (!completed && typeof cb.onError === 'function') cb.onError()
  }
}

function ensurePlayer() {
  const store = getStore()
  if (store.player) {
    try {
      const st = store.player.getStatus()
      if (typeof st === 'number') return store.player
    } catch (e) {}
    store.player = null
  }

  const ply = create(id.PLAYER)
  if (!ply || typeof ply.prepare !== 'function') return null

  if (typeof ply.addEventListener === 'function' && ply.event) {
    ply.addEventListener(ply.event.PREPARE, (ok) => {
      if (ok) {
        store.isPlaying = true
        const cb = store.playerCallbacks
        if (cb && typeof cb.onStart === 'function') cb.onStart()
        try {
          ply.start()
        } catch (e) {
          setTimeout(() => finishPlayback(false), 0)
        }
      } else {
        // NEVER call stop()/release() synchronously inside PREPARE!
        setTimeout(() => finishPlayback(false), 0)
      }
    })

    ply.addEventListener(ply.event.COMPLETE, () => {
      // NEVER call stop()/release() synchronously inside COMPLETE!
      setTimeout(() => finishPlayback(true), 0)
    })
  }

  store.player = ply
  return ply
}

function ensureRecorder() {
  const store = getStore()
  if (store.recorder) {
    try {
      if (typeof store.recorder.getStatus !== 'function' || typeof store.recorder.getStatus() === 'number') {
        return store.recorder
      }
    } catch (e) {}
    store.recorder = null
  }

  const rec = create(id.RECORDER)
  if (!rec || typeof rec.start !== 'function') return null
  store.recorder = rec
  return rec
}

/**
 * Checks/requests `device:os.mic` permission.
 * Returns true if already granted; if prompting, invokes `onGranted()` when approved.
 */
export function ensureMicPermission(onGranted) {
  try {
    const status = queryPermission({ permissions: ['device:os.mic'] })
    if (status && status[0] === 0) {
      requestPermission({
        permissions: ['device:os.mic'],
        callback: (res) => {
          if (res && res[0] === 2 && typeof onGranted === 'function') {
            onGranted()
          }
        },
      })
      return false
    }
  } catch (e) {}
  return true
}

/**
 * Starts OPUS voice recording to `targetPath` (deleting any stale `fileName` first).
 * Keeps the shared Player intact (stops active playback only if currently playing).
 * Returns `{ ok: boolean, error?: string }`.
 */
export function startVoiceRecording(fileName, targetPath) {
  const store = getStore()
  if (store.isPlaying) {
    stopActivePlayback()
  }

  try {
    const rec = ensureRecorder()
    if (!rec) {
      return { ok: false, error: 'Recorder unavailable' }
    }
    try {
      rmSync({ path: fileName })
    } catch (e) {}
    if (typeof rec.setFormat === 'function') {
      rec.setFormat(codec.OPUS, { target_file: targetPath })
    }
    rec.start()
    store.isRecording = true
    return { ok: true }
  } catch (e) {
    // If a kept recorder handle went stale across page replace(), retry once cleanly
    store.recorder = null
    try {
      const rec = ensureRecorder()
      if (!rec) return { ok: false, error: String(e) }
      try {
        rmSync({ path: fileName })
      } catch (rmErr) {}
      if (typeof rec.setFormat === 'function') {
        rec.setFormat(codec.OPUS, { target_file: targetPath })
      }
      rec.start()
      store.isRecording = true
      return { ok: true }
    } catch (retryErr) {
      store.isRecording = false
      return { ok: false, error: String(retryErr) }
    }
  }
}

/**
 * Stops active voice recording without destroying the shared Recorder handle.
 */
export function stopVoiceRecording() {
  const store = getStore()
  if (store.isRecording && store.recorder) {
    try {
      store.recorder.stop()
    } catch (e) {}
  }
  store.isRecording = false
}

/**
 * Plays an MP3 or OPUS file using the single shared Balance-safe Player.
 * `callbacks`: `{ onStart?, onComplete?, onError? }`.
 */
export function playAudioFile(filePath, callbacks) {
  const store = getStore()
  if (store.isRecording) {
    stopVoiceRecording()
  }

  const startNow = () => {
    try {
      const ply = ensurePlayer()
      if (!ply) {
        if (callbacks && typeof callbacks.onError === 'function') callbacks.onError()
        return
      }
      store.playerCallbacks = callbacks || null
      store.playerNeedsRelease = true
      ply.setSource(ply.source.FILE, { file: filePath })
      ply.prepare()
    } catch (e) {
      store.playerNeedsRelease = false
      store.playerCallbacks = null
      if (callbacks && typeof callbacks.onError === 'function') callbacks.onError()
    }
  }

  if (store.isPlaying) {
    stopActivePlayback()
    setTimeout(startNow, SWITCH_WAIT_MS)
  } else {
    startNow()
  }
}

/**
 * Stops and releases the Player ONLY if playback is still active.
 * Safe to call on EXIT / NEW / onDestroy — guarantees zero double-release crashes.
 */
export function stopActivePlayback() {
  const store = getStore()
  store.playerCallbacks = null
  if (store.isPlaying && store.player && store.playerNeedsRelease) {
    store.playerNeedsRelease = false
    try {
      store.player.stop()
    } catch (e) {}
    try {
      if (typeof store.player.release === 'function') store.player.release()
    } catch (e) {}
  }
  store.isPlaying = false
}

/**
 * Detaches a destroyed page's callbacks so late events never touch deleted widgets.
 */
export function detachPlayerCallbacks(callbacks) {
  const store = getStore()
  if (callbacks && store.playerCallbacks === callbacks) {
    store.playerCallbacks = null
  }
}
