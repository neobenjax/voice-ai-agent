import { createWidget, widget, prop, createKeyboard, deleteKeyboard, inputType } from '@zos/ui'
import { push, replace } from '@zos/router'
import { create, id, codec } from '@zos/media'
import { readFileSync, writeFileSync, statSync, rmSync } from '@zos/fs'
import { queryPermission, requestPermission } from '@zos/app'
import {
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
} from '@zos/display'
import { BasePage } from '@zeppos/zml/base-page'
import {
  HEADER_STATUS,
  TIMER_TEXT,
  REPLY_TEXT,
  MIC_BUTTON,
  MUTE_BUTTON,
  NEW_CHAT_BUTTON,
} from './index.r.layout'

const MAX_RECORD_SECONDS = 30
const MAX_UPLOAD_BYTES = 128 * 1024
const RECORD_FILE_NAME = 'voice_cmd.opus'
const RECORD_FILE_PATH = `data://${RECORD_FILE_NAME}`
const REQUEST_TIMEOUT_MS = 35000

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  const len = bytes.length
  // Build in 768-byte chunks (multiple of 3) to avoid tens of thousands of QuickJS string allocations
  const chunks = []
  const chunkSize = 768
  for (let start = 0; start < len; start += chunkSize) {
    const end = Math.min(start + chunkSize, len)
    const parts = []
    for (let i = start; i < end; i += 3) {
      const a = bytes[i]
      const b = i + 1 < len ? bytes[i + 1] : 0
      const c = i + 2 < len ? bytes[i + 2] : 0
      const triple = (a << 16) | (b << 8) | c
      parts.push(
        B64_CHARS[(triple >> 18) & 63],
        B64_CHARS[(triple >> 12) & 63],
        i + 1 < len ? B64_CHARS[(triple >> 6) & 63] : '=',
        i + 2 < len ? B64_CHARS[triple & 63] : '='
      )
    }
    chunks.push(parts.join(''))
  }
  return chunks.join('')
}

const B64_LOOKUP = (() => {
  const map = new Uint8Array(128)
  for (let i = 0; i < B64_CHARS.length; i++) {
    map[B64_CHARS.charCodeAt(i)] = i
  }
  return map
})()

function base64ToArrayBuffer(b64) {
  const clean = String(b64 || '')
  const len = clean.length
  let pad = 0
  if (len >= 2 && clean[len - 1] === '=') pad += 1
  if (len >= 2 && clean[len - 2] === '=') pad += 1
  const outLen = Math.floor((len * 3) / 4) - pad
  const bytes = new Uint8Array(outLen)
  let p = 0
  for (let i = 0; i < len; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)]
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)]
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)]
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)]
    const triple = (a << 18) | (b << 12) | (c << 6) | d
    if (p < outLen) bytes[p++] = (triple >> 16) & 255
    if (p < outLen) bytes[p++] = (triple >> 8) & 255
    if (p < outLen) bytes[p++] = triple & 255
  }
  return bytes.buffer
}

Page(
  BasePage({
    state: {
      isRecording: false,
      isBusy: false,
      isPlaying: false,
      isTestPlayback: false,
      usedPlayer: false,
      recordSeconds: 0,
      timerHandle: null,
      busyTimeoutHandle: null,
      audioAutoPlay: true,
      autoListenAfterReply: false,
      sessionId: '',
      recorder: null,
      player: null,
      lastAudioPath: '',
      mediaError: '',
      playerError: '',
      widgets: {},
    },

    onInit() {
      const app = getApp()
      if (app && app.globalData) {
        this.state.sessionId = app.globalData.sessionId || ''
        this.state.audioAutoPlay = app.globalData.audioAutoPlay !== false
      }
      this.syncSettingsFromPhone()
    },

    build() {
      this.state.widgets.status = createWidget(widget.TEXT, HEADER_STATUS)
      this.state.widgets.timer = createWidget(widget.TEXT, TIMER_TEXT)
      this.state.widgets.reply = createWidget(widget.TEXT, REPLY_TEXT)

      this.state.widgets.micBtn = createWidget(widget.BUTTON, {
        ...MIC_BUTTON,
        click_func: () => this.onMicTap(),
      })

      this.state.widgets.muteBtn = createWidget(widget.BUTTON, {
        ...MUTE_BUTTON,
        text: this.state.audioAutoPlay ? 'AUDIO: ON' : 'MUTED',
        click_func: () => this.toggleAudioAutoPlay(),
      })

      this.state.widgets.newChatBtn = createWidget(widget.BUTTON, {
        ...NEW_CHAT_BUTTON,
        click_func: () => this.startNewChat(),
      })

      const app = getApp()
      if (app && app.globalData && app.globalData.lastReplyText) {
        this.setReply(app.globalData.lastReplyText)
      }
      if (app && app.globalData && app.globalData.pendingPlayPath) {
        const toPlay = app.globalData.pendingPlayPath
        app.globalData.pendingPlayPath = ''
        this.state.lastAudioPath = toPlay
        this.setStatus('Reply received')
        setTimeout(() => {
          this.playReplyAudio(toPlay)
        }, 250)
      } else if (app && app.globalData && app.globalData.autoConfirmRecordSec) {
        const sec = app.globalData.autoConfirmRecordSec
        app.globalData.autoConfirmRecordSec = 0
        this.keepAwake(60000)
        this.setStatus('Say Yes / No')
        this.setTimerText('Opening mic...')
        // 600ms cooldown after page/confirm teardown so RTOS audio codec is 100% free
        setTimeout(() => {
          this.startRecording(sec)
        }, 600)
      } else if (app && app.globalData && app.globalData.startListeningOnLoad) {
        app.globalData.startListeningOnLoad = false
        this.keepAwake(60000)
        setTimeout(() => {
          this.startRecording()
        }, 600)
      }
    },

    keepAwake(durationMs = 60000) {
      try {
        setPageBrightTime({ brightTime: durationMs })
      } catch (e) {}
      try {
        pauseDropWristScreenOff({ duration: durationMs })
      } catch (e) {}
    },

    allowSleep() {
      try {
        resetDropWristScreenOff()
      } catch (e) {}
      try {
        resetPageBrightTime()
      } catch (e) {}
    },

    initMedia() {
      try {
        const permStatus = queryPermission({ permissions: ['device:os.mic'] })
        if (permStatus && permStatus[0] === 0) {
          requestPermission({
            permissions: ['device:os.mic'],
            callback: (res) => {
              console.log('device:os.mic permission result:', res)
              if (res && res[0] === 2) {
                this.initRecorderInstance()
              }
            },
          })
          return
        }
      } catch (e) {
        console.log('queryPermission err:', e)
      }
      this.initRecorderInstance()
    },

    initRecorderInstance() {
      try {
        const rec = create(id.RECORDER)
        if (rec && typeof rec.start === 'function') {
          this.state.recorder = rec
          this.state.mediaError = ''
          if (typeof rec.addEventListener === 'function' && rec.event) {
            rec.addEventListener(rec.event.START, (res) => {
              console.log('Recorder START event:', res)
            })
            rec.addEventListener(rec.event.STOP, () => {
              console.log('Recorder STOP event')
            })
          }
        } else {
          const detail = rec ? JSON.stringify(rec) : 'null'
          this.state.mediaError = `RECORDER unavailable: ${detail}`
          console.log(this.state.mediaError)
        }
      } catch (e) {
        this.state.mediaError = `RECORDER init err: ${String(e)}`
        console.log(this.state.mediaError)
      }
    },

    releaseRecorder() {
      if (this.state.recorder) {
        try {
          if (typeof this.state.recorder.release === 'function') {
            this.state.recorder.release()
          }
        } catch (e) {}
        this.state.recorder = null
      }
    },

    releasePlayer() {
      this.state.isPlaying = false
      if (this.state.player) {
        try {
          this.state.player.stop()
        } catch (e) {}
        this.state.player = null
      }
    },

    ensurePlayer() {
      // Free recorder hardware codec first so create(id.PLAYER) does not return null
      this.releaseRecorder()
      if (this.state.player) return this.state.player
      try {
        const ply = create(id.PLAYER)
        if (ply && typeof ply.prepare === 'function') {
          this.state.usedPlayer = true
          this.state.player = ply
          this.state.playerError = ''
          if (typeof ply.setVolume === 'function') {
            try {
              ply.setVolume(90)
            } catch (e) {}
          }
          if (typeof ply.addEventListener === 'function' && ply.event) {
            ply.addEventListener(ply.event.PREPARE, (result) => {
              console.log('Player PREPARE event:', result)
              if (result) {
                this.setTimerText('Playing audio...')
                ply.start()
              } else {
                this.state.isPlaying = false
                this.state.player = null
                this.setStatus('Audio prepare failed')
                this.setTimerText('PREPARE returned false')
              }
            })
            ply.addEventListener(ply.event.COMPLETE, () => {
              const wasTest = this.state.isTestPlayback
              this.state.isTestPlayback = false
              this.state.isPlaying = false
              this.state.player = null
              // Clean up temp reply.mp3 after playback finishes so storage stays tidy
              try {
                rmSync({ path: 'reply.mp3' })
              } catch (e) {}
              this.allowSleep()
              this.setStatus('Ready for follow-up')
              this.setTimerText('Tap Mic to follow up')
              // Never create RECORDER on the same page that used PLAYER (causes RTOS reboot).
              // Instead, replace() the page first so Zepp OS cleanly releases PLAYER before opening RECORDER.
              if (!wasTest && this.state.autoListenAfterReply && !this.state.isRecording && !this.state.isBusy) {
                setTimeout(() => {
                  if (!this.state.isRecording && !this.state.isBusy && !this.state.isPlaying) {
                    const app = getApp()
                    if (app && app.globalData) {
                      app.globalData.startListeningOnLoad = true
                    }
                    replace({ url: 'page/index' })
                  }
                }, 500)
              }
            })
          }
          return ply
        } else {
          let perms = ''
          try {
            perms = JSON.stringify(
              queryPermission({
                permissions: ['device:os.mic', 'device:os.speaker', 'device:os.player'],
              })
            )
          } catch (pe) {}
          this.state.playerError = `PLAYER:${String(ply)} id:${id.PLAYER} p:${perms}`
          console.log(this.state.playerError)
        }
      } catch (e) {
        this.state.playerError = `PLAYER err: ${String(e)}`
        console.log(this.state.playerError)
      }
      return null
    },

    syncSettingsFromPhone() {
      this.request({ method: 'GET_SETTINGS' })
        .then((res) => {
          if (!res) return
          this.state.audioAutoPlay = res.audioAutoPlay !== false
          this.state.autoListenAfterReply = res.autoListenAfterReply === true
          const app = getApp()
          if (app && app.globalData) {
            app.globalData.autoListenAfterReply = this.state.autoListenAfterReply
          }
          this.updateMuteButton()
        })
        .catch(() => {
          // Use local defaults if phone not yet reachable
        })
    },

    setStatus(text) {
      if (this.state.widgets.status) {
        this.state.widgets.status.setProperty(prop.TEXT, text)
      }
    },

    setTimerText(text) {
      if (this.state.widgets.timer) {
        this.state.widgets.timer.setProperty(prop.TEXT, text)
      }
    },

    setReply(text) {
      const app = getApp()
      if (app && app.globalData) {
        app.globalData.lastReplyText = text
      }
      if (this.state.widgets.reply) {
        this.state.widgets.reply.setProperty(prop.TEXT, String(text || '').slice(0, 260))
      }
    },

    updateMicButton() {
      if (!this.state.widgets.micBtn) return
      if (this.state.isRecording) {
        this.state.widgets.micBtn.setProperty(prop.MORE, {
          ...MIC_BUTTON,
          normal_color: 0xdc2626,
          press_color: 0xb91c1c,
          text: 'STOP',
        })
      } else {
        this.state.widgets.micBtn.setProperty(prop.MORE, {
          ...MIC_BUTTON,
          text: this.state.isBusy ? 'WAIT...' : 'TALK',
        })
      }
    },

    updateMuteButton() {
      const app = getApp()
      if (app && app.globalData) {
        app.globalData.audioAutoPlay = this.state.audioAutoPlay
      }
      if (this.state.widgets.muteBtn) {
        this.state.widgets.muteBtn.setProperty(
          prop.TEXT,
          this.state.audioAutoPlay ? 'AUDIO: ON' : 'MUTED'
        )
      }
    },

    toggleAudioAutoPlay() {
      this.state.audioAutoPlay = !this.state.audioAutoPlay
      if (!this.state.audioAutoPlay) {
        this.state.isTestPlayback = false
        this.releasePlayer()
        this.setTimerText('Audio muted')
      } else {
        this.setTimerText('Audio replies ON')
      }
      this.updateMuteButton()
    },

    testWatchSpeaker() {
      // Plays last received TTS reply (or last recorded voice clip) without triggering auto-listen
      let candidate = this.state.lastAudioPath
      if (!candidate) {
        try {
          if (statSync({ path: 'reply.mp3' })) {
            candidate = 'data://reply.mp3'
          } else if (statSync({ path: RECORD_FILE_NAME })) {
            candidate = RECORD_FILE_PATH
          }
        } catch (e) {}
      }
      if (!candidate) {
        this.setTimerText('Audio ON (no clip yet)')
        return
      }
      this.state.isTestPlayback = true
      this.setTimerText(`Play: ${candidate.slice(-16)}`)
      this.playReplyAudio(candidate)
    },

    clearBusyTimeout() {
      if (this.state.busyTimeoutHandle) {
        clearTimeout(this.state.busyTimeoutHandle)
        this.state.busyTimeoutHandle = null
      }
    },

    startBusyTimeout() {
      this.clearBusyTimeout()
      this.state.busyTimeoutHandle = setTimeout(() => {
        if (!this.state.isBusy) return
        this.state.isBusy = false
        this.updateMicButton()
        this.setStatus('Timed out')
        this.setTimerText('Tap TALK to retry')
      }, REQUEST_TIMEOUT_MS)
    },

    startNewChat() {
      if (this.state.timerHandle) {
        clearInterval(this.state.timerHandle)
        this.state.timerHandle = null
      }
      this.clearBusyTimeout()
      if (this.state.isRecording && this.state.recorder) {
        try {
          this.state.recorder.stop()
        } catch (e) {}
      }
      this.state.isRecording = false
      this.state.isBusy = false
      this.state.sessionId = ''
      const app = getApp()
      if (app && app.globalData) {
        app.globalData.sessionId = ''
        app.globalData.lastReplyText = ''
      }
      this.updateMicButton()
      this.setStatus('New conversation')
      this.setTimerText('Tap Mic (max 60s)')
      this.setReply('Ask anything or give a Google Workspace command.')
    },

    onMicTap() {
      if (this.state.isBusy) return
      if (this.state.isRecording) {
        this.stopRecordingAndSend()
        return
      }
      // If this page already used PLAYER, replace() the page first so Zepp OS destroys the
      // native PLAYER handle before creating RECORDER (prevents Amazfit Balance RTOS reboot).
      if (this.state.usedPlayer) {
        const app = getApp()
        if (app && app.globalData) {
          app.globalData.startListeningOnLoad = true
        }
        replace({ url: 'page/index' })
        return
      }
      // Prefer Zepp OS 4.0 native Voice Input Keyboard (fast, no partner mic whitelist required)
      const hasVoiceKb =
        typeof createKeyboard === 'function' &&
        inputType &&
        (inputType.VOICE !== undefined || inputType.CHAR !== undefined)
      if (hasVoiceKb) {
        this.openVoiceKeyboard()
        return
      }
      console.log('createKeyboard unavailable:', typeof createKeyboard, inputType)
      this.startRecording()
    },

    openVoiceKeyboard() {
      if (this.state.player) {
        try {
          this.state.player.stop()
        } catch (e) {}
      }
      this.setStatus('Listening...')
      this.setTimerText('Speak your command')
      try {
        const mode = inputType.VOICE !== undefined ? inputType.VOICE : inputType.CHAR
        createKeyboard({
          inputType: mode,
          onComplete: (_kb, result) => {
            try {
              deleteKeyboard()
            } catch (e) {}
            const spokenText = result && result.data ? String(result.data).trim() : ''
            if (!spokenText) {
              this.setStatus('Ready to listen')
              this.setTimerText('Tap Mic to speak')
              return
            }
            this.sendTextTurn(spokenText)
          },
          onCancel: () => {
            try {
              deleteKeyboard()
            } catch (e) {}
            this.setStatus('Cancelled')
            this.setTimerText('Tap Mic to speak')
          },
        })
      } catch (e) {
        this.setStatus('Voice input error')
        this.setReply(`Voice keyboard err: ${String(e)}`)
      }
    },

    sendTextTurn(spokenText) {
      this.state.isBusy = true
      this.updateMicButton()
      this.setStatus('Thinking...')
      this.setTimerText('Asking Gemini...')
      this.setReply(`"${spokenText}"`)

      this.request({
        method: 'SEND_TEXT_TURN',
        params: {
          text: spokenText,
          sessionId: this.state.sessionId,
          ttsEnabled: this.state.audioAutoPlay,
          traceId: `w_${Date.now()}`,
        },
      }).catch((err) => {
        this.state.isBusy = false
        this.updateMicButton()
        this.setStatus('Phone unreachable')
        this.setReply(`Side service error: ${String(err)}`)
      })
    },

    startRecording(autoStopSeconds) {
      const limitSec = autoStopSeconds || MAX_RECORD_SECONDS
      if (!this.state.recorder) {
        // Retry lazy initialization in case onInit ran before media subsystem was ready
        this.initMedia()
      }
      if (!this.state.recorder) {
        const recMsg = this.state.mediaError || 'create(id.RECORDER) unavailable'
        const plyMsg = this.state.playerError ? ` | ${this.state.playerError}` : ' | PLAYER: OK'
        this.setStatus('Mic unavailable')
        this.setTimerText('Check RECORDER permission')
        this.setReply(`${recMsg}${plyMsg}`)
        return
      }
      let step = 'stop_player'
      try {
        this.keepAwake(60000)
        this.releasePlayer()
        step = 'clean_old_file'
        try {
          rmSync({ path: RECORD_FILE_NAME })
        } catch (e) {}
        step = 'setFormat'
        if (typeof this.state.recorder.setFormat === 'function') {
          this.state.recorder.setFormat(codec.OPUS, { target_file: RECORD_FILE_PATH })
        }
        step = 'recorder.start'
        this.state.recorder.start()
        this.state.isRecording = true
        this.state.recordSeconds = 0
        this.setStatus(autoStopSeconds ? 'Say Yes / No...' : 'Listening...')
        this.setTimerText(
          autoStopSeconds ? `Auto-send in ${limitSec}s` : `0s / ${limitSec}s`
        )
        step = 'updateMicButton'
        this.updateMicButton()

        step = 'setInterval'
        this.state.timerHandle = setInterval(() => {
          this.state.recordSeconds += 1
          const remaining = Math.max(0, limitSec - this.state.recordSeconds)
          this.setTimerText(
            autoStopSeconds ? `Auto-send in ${remaining}s` : `${this.state.recordSeconds}s / ${limitSec}s`
          )
          if (this.state.recordSeconds >= limitSec) {
            this.stopRecordingAndSend()
          }
        }, 1000)
      } catch (e) {
        this.setStatus('Mic start failed')
        this.setReply(`Err @ ${step}: ${String(e)}`)
        console.log(`Mic start failed at ${step}:`, e)
        this.state.isRecording = false
        this.updateMicButton()
      }
    },

    stopRecordingAndSend() {
      if (this.state.timerHandle) {
        clearInterval(this.state.timerHandle)
        this.state.timerHandle = null
      }
      this.state.isRecording = false
      this.state.isBusy = true
      this.updateMicButton()
      this.keepAwake(60000)
      this.startBusyTimeout()

      try {
        this.state.recorder.stop()
      } catch (e) {
        console.log('Stop recorder error:', e)
      }
      this.releaseRecorder()

      this.setStatus('Preparing audio...')
      this.setTimerText('Reading voice file...')

      // Allow recorder 250ms to flush data://voice_cmd.opus to disk
      setTimeout(() => {
        try {
          const st = statSync({ path: RECORD_FILE_NAME })
          if (!st || !st.size) {
            this.clearBusyTimeout()
            this.state.isBusy = false
            this.updateMicButton()
            this.setStatus('Empty recording')
            this.setTimerText('Tap TALK & speak louder')
            return
          }
          if (st.size > MAX_UPLOAD_BYTES) {
            this.clearBusyTimeout()
            this.state.isBusy = false
            this.updateMicButton()
            this.setStatus('Recording too long')
            this.setTimerText(`${Math.round(st.size / 1024)}KB (max 128KB)`)
            return
          }

          const buf = readFileSync({ path: RECORD_FILE_NAME })
          if (!buf || !buf.byteLength) {
            this.clearBusyTimeout()
            this.state.isBusy = false
            this.updateMicButton()
            this.setStatus('Empty recording')
            this.setTimerText('Tap TALK & speak louder')
            return
          }

          const kb = (buf.byteLength / 1024).toFixed(1)
          this.setStatus('Sending to phone...')
          this.setTimerText(`Uploading ${kb} KB...`)

          const audioBase64 = arrayBufferToBase64(buf)
          const traceId = `w_${Date.now()}`
          const app = getApp()
          const pendingActionId =
            app && app.globalData && app.globalData.voiceConfirmActionId
              ? app.globalData.voiceConfirmActionId
              : ''
          if (app && app.globalData) {
            app.globalData.voiceConfirmActionId = ''
          }

          try {
            this.request({
              method: 'SEND_VOICE_TURN',
              params: {
                audioBase64,
                fileName: RECORD_FILE_NAME,
                sessionId: this.state.sessionId,
                pendingActionId,
                ttsEnabled: this.state.audioAutoPlay,
                traceId,
              },
            }).catch((err) => {
              this.clearBusyTimeout()
              this.state.isBusy = false
              this.updateMicButton()
              this.setStatus('Send failed')
              this.setTimerText('Phone unreachable')
              this.setReply(`Upload err: ${String(err)}`)
            })
          } catch (bleErr) {
            this.clearBusyTimeout()
            this.state.isBusy = false
            this.updateMicButton()
            this.setStatus('BLE disconnected')
            this.setTimerText('Open Zepp app & retry')
            this.setReply(`BLE err: ${String(bleErr)}`)
          }
        } catch (e) {
          this.clearBusyTimeout()
          this.state.isBusy = false
          this.updateMicButton()
          this.setStatus('Read audio failed')
          this.setReply(`FS err: ${String(e)}`)
        }
      }, 250)
    },

    playReplyAudio(filePath) {
      if (this.state.isPlaying) return
      const ply = this.ensurePlayer()
      if (!ply) {
        this.setTimerText(this.state.playerError || 'PLAYER unavailable')
        return
      }
      try {
        this.keepAwake(60000)
        this.state.isPlaying = true
        this.setStatus('Speaking...')
        this.setTimerText('Preparing audio...')
        ply.setSource(ply.source.FILE, { file: filePath })
        ply.prepare()
      } catch (e) {
        this.state.isPlaying = false
        console.log('Player error:', e)
        this.setStatus('Ready')
        this.setTimerText(`Play err: ${String(e).slice(0, 28)}`)
      }
    },

    // Invoked by Side Service via this.call() when backend responds
    onCall(req) {
      if (!req) return
      if (req.method === 'AUDIO_DEBUG') {
        const msg = req.params && req.params.msg ? String(req.params.msg) : ''
        if (msg) this.setTimerText(msg.slice(0, 36))
        if (msg.indexOf('transferred') !== -1) {
          try {
            const st = statSync({ path: 'reply.mp3' })
            if (st && st.size > 0) {
              this.state.lastAudioPath = 'data://reply.mp3'
              this.setTimerText(`MP3 saved (${Math.round(st.size / 1024)}KB)`)
            }
          } catch (e) {}
        }
        return
      }
      if (req.method !== 'ASSISTANT_REPLY') return
      const payload = req.params || {}
      this.clearBusyTimeout()
      this.state.isBusy = false
      this.updateMicButton()

      if (payload.sessionId) {
        this.state.sessionId = payload.sessionId
        const app = getApp()
        if (app && app.globalData) {
          app.globalData.sessionId = payload.sessionId
        }
      }

      if (payload.status === 'needs_confirmation' && payload.pendingAction) {
        const app = getApp()
        if (app && app.globalData) {
          app.globalData.pendingAction = payload.pendingAction
          app.globalData.lastReplyText = payload.replyText || payload.pendingAction.summary
          app.globalData.autoListenAfterReply = this.state.autoListenAfterReply
          if (payload.audioBase64 && this.state.audioAutoPlay) {
            try {
              const mp3Buf = base64ToArrayBuffer(payload.audioBase64)
              writeFileSync({ path: 'reply.mp3', data: mp3Buf })
              app.globalData.pendingPlayPath = 'data://reply.mp3'
            } catch (e) {
              console.log('Save confirm MP3 err:', e)
            }
          }
        }
        // Use replace() instead of push() so Zepp OS destroys page/index (freeing RECORDER & RAM) before confirm mounts
        replace({ url: 'page/confirm' })
        return
      }

      this.setStatus(payload.status === 'error' ? 'Error' : 'Reply received')
      this.setTimerText(payload.traceId ? `Trace: ${String(payload.traceId).slice(0, 8)}` : 'Tap Mic to follow up')
      this.setReply(payload.replyText || 'Done.')

      // Save compact MP3 directly via @zos/fs and replace page to release native RECORDER codec lock
      if (payload.audioBase64 && this.state.audioAutoPlay) {
        try {
          const mp3Buf = base64ToArrayBuffer(payload.audioBase64)
          writeFileSync({ path: 'reply.mp3', data: mp3Buf })
          const app = getApp()
          if (app && app.globalData) {
            app.globalData.pendingPlayPath = 'data://reply.mp3'
          }
          // Replace page so Zepp OS destroys the RECORDER handle before creating PLAYER
          replace({ url: 'page/index' })
        } catch (e) {
          this.allowSleep()
          this.setTimerText(`Save MP3 err: ${String(e).slice(0, 22)}`)
        }
      } else {
        this.allowSleep()
      }
    },

    onDestroy() {
      if (this.state.timerHandle) {
        clearInterval(this.state.timerHandle)
        this.state.timerHandle = null
      }
      this.clearBusyTimeout()
      try {
        if (this.state.recorder && this.state.isRecording) this.state.recorder.stop()
      } catch (e) {}
      this.releaseRecorder()
      this.releasePlayer()
      this.allowSleep()
      this.state.widgets = {}
    },
  })
)
