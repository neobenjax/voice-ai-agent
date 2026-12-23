import { createWidget, widget, prop } from '@zos/ui'
import { replace } from '@zos/router'
import { readFileSync, writeFileSync, statSync } from '@zos/fs'
import { BasePage } from '@zeppos/zml/base-page'
import { COLORS, BG_FILL, RING_TRACK, RING_ACTIVE } from '../utils/theme'
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  cleanDisplayText,
  formatTimerMMSS,
} from '../utils/codec'
import { keepAwake, allowSleep } from '../utils/awake'
import {
  ensureMicPermission,
  startVoiceRecording,
  stopVoiceRecording,
} from '../utils/media'
import {
  TOP_BADGE,
  CENTER_PROMPT,
  HERO_MIC_BUTTON,
  SUB_LABEL,
  BOTTOM_PILL_BUTTON,
} from './index.r.layout'

const MAX_RECORD_SECONDS = 30
const MAX_UPLOAD_BYTES = 128 * 1024
const RECORD_FILE_NAME = 'voice_cmd.opus'
const RECORD_FILE_PATH = `data://${RECORD_FILE_NAME}`
const REQUEST_TIMEOUT_MS = 35000

/**
 * Steps 01 (Idle), 02 (Listening - Blue Ring), and 03 (Processing - Red Ring).
 * RECORDER ONLY: Never creates id.PLAYER on this page so Zepp OS hardware audio codec stays conflict-free.
 */
Page(
  BasePage({
    state: {
      mode: 'idle', // 'idle' | 'listening' | 'processing'
      recordSeconds: 0,
      timerHandle: null,
      ringAnimHandle: null,
      ringPulseBig: false,
      ringAngle: 0,
      busyTimeoutHandle: null,
      audioAutoPlay: true,
      sessionId: '',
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
      createWidget(widget.FILL_RECT, BG_FILL)
      this.state.widgets.ringTrack = createWidget(widget.ARC, RING_TRACK)
      this.state.widgets.ringActive = createWidget(widget.ARC, RING_ACTIVE)

      this.state.widgets.topBadge = createWidget(widget.TEXT, TOP_BADGE)
      this.state.widgets.centerPrompt = createWidget(widget.TEXT, CENTER_PROMPT)

      this.state.widgets.micBtn = createWidget(widget.BUTTON, {
        ...HERO_MIC_BUTTON,
        click_func: () => this.onMicTap(),
      })

      this.state.widgets.subLabel = createWidget(widget.TEXT, SUB_LABEL)

      this.state.widgets.bottomBtn = createWidget(widget.BUTTON, {
        ...BOTTOM_PILL_BUTTON,
        text: this.state.audioAutoPlay ? 'AUDIO: ON' : 'MUTED',
        click_func: () => this.onBottomBtnTap(),
      })

      const app = getApp()
      if (app && app.globalData && app.globalData.startListeningOnLoad) {
        app.globalData.startListeningOnLoad = false
        keepAwake(60000)
        // Safe 500ms cooldown after page/playback destroyed PLAYER
        setTimeout(() => {
          this.startRecording()
        }, 500)
      }
    },

    syncSettingsFromPhone() {
      this.request({ method: 'GET_SETTINGS' })
        .then((res) => {
          if (!res) return
          const app = getApp()
          const userMuted = Boolean(app && app.globalData && app.globalData.userMutedOverride)
          if (!userMuted) {
            this.state.audioAutoPlay = res.audioAutoPlay !== false
          }
          if (app && app.globalData) {
            app.globalData.audioAutoPlay = this.state.audioAutoPlay
            app.globalData.autoListenAfterReply = res.autoListenAfterReply === true
          }
          if (this.state.mode === 'idle') {
            this.updateBottomButton()
          }
        })
        .catch(() => {})
    },

    stopRingAnim() {
      if (this.state.ringAnimHandle) {
        clearInterval(this.state.ringAnimHandle)
        this.state.ringAnimHandle = null
      }
    },

    setRingState(mode) {
      this.stopRingAnim()
      const arc = this.state.widgets.ringActive
      if (!arc) return

      if (mode === 'idle') {
        arc.setProperty(prop.MORE, {
          ...RING_ACTIVE,
          start_angle: 0,
          end_angle: 360,
          line_width: 10,
          color: COLORS.ringIdle,
        })
        return
      }

      if (mode === 'listening') {
        this.state.ringPulseBig = false
        arc.setProperty(prop.MORE, {
          ...RING_ACTIVE,
          start_angle: 0,
          end_angle: 360,
          line_width: 12,
          color: COLORS.ringListening,
        })
        this.state.ringAnimHandle = setInterval(() => {
          this.state.ringPulseBig = !this.state.ringPulseBig
          if (this.state.widgets.ringActive) {
            this.state.widgets.ringActive.setProperty(prop.MORE, {
              ...RING_ACTIVE,
              start_angle: 0,
              end_angle: 360,
              line_width: this.state.ringPulseBig ? 15 : 9,
              color: COLORS.ringListening,
            })
          }
        }, 700)
        return
      }

      if (mode === 'processing') {
        this.state.ringAngle = 0
        this.state.ringAnimHandle = setInterval(() => {
          this.state.ringAngle = (this.state.ringAngle + 30) % 360
          if (this.state.widgets.ringActive) {
            this.state.widgets.ringActive.setProperty(prop.MORE, {
              ...RING_ACTIVE,
              start_angle: this.state.ringAngle,
              end_angle: this.state.ringAngle + 120,
              line_width: 12,
              color: COLORS.ringProcessing,
            })
          }
        }, 160)
      }
    },

    applyUiMode(mode, subText, promptText) {
      this.state.mode = mode
      this.setRingState(mode)

      if (mode === 'idle') {
        this.state.widgets.topBadge.setProperty(prop.MORE, {
          ...TOP_BADGE,
          color: COLORS.outline,
          text: 'AETHER AI',
        })
        this.state.widgets.centerPrompt.setProperty(
          prop.TEXT,
          promptText || 'Voice Assistant'
        )
        this.state.widgets.micBtn.setProperty(prop.MORE, {
          ...HERO_MIC_BUTTON,
          normal_color: COLORS.primaryContainer,
          press_color: COLORS.primaryPress,
          text: 'TALK',
        })
        this.state.widgets.subLabel.setProperty(prop.MORE, {
          ...SUB_LABEL,
          color: COLORS.onBackground,
          text: subText || 'TAP TO SPEAK',
        })
        this.updateBottomButton()
        return
      }

      if (mode === 'listening') {
        this.state.widgets.topBadge.setProperty(prop.MORE, {
          ...TOP_BADGE,
          color: COLORS.ringListening,
          text: 'LISTENING',
        })
        this.state.widgets.centerPrompt.setProperty(
          prop.TEXT,
          promptText || 'Speak your command...'
        )
        this.state.widgets.micBtn.setProperty(prop.MORE, {
          ...HERO_MIC_BUTTON,
          normal_color: COLORS.ringListening,
          press_color: COLORS.primaryContainer,
          text: 'STOP',
        })
        this.state.widgets.subLabel.setProperty(prop.MORE, {
          ...SUB_LABEL,
          color: COLORS.onBackground,
          text: subText || '00:00',
        })
        this.state.widgets.bottomBtn.setProperty(prop.MORE, {
          ...BOTTOM_PILL_BUTTON,
          text: 'CANCEL',
          color: COLORS.error,
        })
        return
      }

      if (mode === 'processing') {
        this.state.widgets.topBadge.setProperty(prop.MORE, {
          ...TOP_BADGE,
          color: COLORS.ringProcessing,
          text: 'PROCESSING',
        })
        this.state.widgets.centerPrompt.setProperty(
          prop.TEXT,
          promptText || 'Checking request...'
        )
        this.state.widgets.micBtn.setProperty(prop.MORE, {
          ...HERO_MIC_BUTTON,
          normal_color: COLORS.surfaceContainer,
          press_color: COLORS.surfaceContainer,
          color: COLORS.ringProcessing,
          text: 'WAIT',
        })
        this.state.widgets.subLabel.setProperty(prop.MORE, {
          ...SUB_LABEL,
          color: COLORS.outline,
          text: subText || 'AGENT BUSY',
        })
        this.state.widgets.bottomBtn.setProperty(prop.MORE, {
          ...BOTTOM_PILL_BUTTON,
          text: 'RESET',
          color: COLORS.onSurfaceVariant,
        })
      }
    },

    updateBottomButton() {
      const app = getApp()
      if (app && app.globalData) {
        app.globalData.audioAutoPlay = this.state.audioAutoPlay
      }
      if (this.state.widgets.bottomBtn) {
        this.state.widgets.bottomBtn.setProperty(prop.MORE, {
          ...BOTTOM_PILL_BUTTON,
          color: this.state.audioAutoPlay ? COLORS.primary : COLORS.outline,
          text: this.state.audioAutoPlay ? 'AUDIO: ON' : 'MUTED',
        })
      }
    },

    onBottomBtnTap() {
      if (this.state.mode === 'idle') {
        this.state.audioAutoPlay = !this.state.audioAutoPlay
        const app = getApp()
        if (app && app.globalData) {
          app.globalData.userMutedOverride = !this.state.audioAutoPlay
        }
        this.updateBottomButton()
        return
      }
      // Cancel listening or reset stuck processing cleanly
      this.resetToIdle('Cancelled')
    },

    resetToIdle(subText) {
      if (this.state.timerHandle) {
        clearInterval(this.state.timerHandle)
        this.state.timerHandle = null
      }
      this.clearBusyTimeout()
      if (this.state.mode === 'listening') {
        stopVoiceRecording()
      }
      allowSleep()
      this.applyUiMode('idle', subText || 'TAP TO SPEAK', 'Voice Assistant')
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
        if (this.state.mode !== 'processing') return
        allowSleep()
        this.applyUiMode('idle', 'TIMED OUT — RETRY', 'No reply from server')
      }, REQUEST_TIMEOUT_MS)
    },

    onMicTap() {
      if (this.state.mode === 'processing') return
      if (this.state.mode === 'listening') {
        this.stopRecordingAndSend()
      } else {
        this.startRecording()
      }
    },

    startRecording() {
      if (!ensureMicPermission(() => this.startRecording())) {
        return
      }

      keepAwake(60000)
      const res = startVoiceRecording(RECORD_FILE_NAME, RECORD_FILE_PATH)
      if (!res.ok) {
        allowSleep()
        this.applyUiMode(
          'idle',
          'MIC UNAVAILABLE',
          cleanDisplayText(res.error || 'Check mic permission', 80)
        )
        return
      }

      this.state.recordSeconds = 0
      this.applyUiMode('listening', '00:00', 'Speak your command...')

      this.state.timerHandle = setInterval(() => {
        this.state.recordSeconds += 1
        if (this.state.widgets.subLabel) {
          this.state.widgets.subLabel.setProperty(
            prop.TEXT,
            formatTimerMMSS(this.state.recordSeconds)
          )
        }
        if (this.state.recordSeconds >= MAX_RECORD_SECONDS) {
          this.stopRecordingAndSend()
        }
      }, 1000)
    },

    stopRecordingAndSend() {
      if (this.state.timerHandle) {
        clearInterval(this.state.timerHandle)
        this.state.timerHandle = null
      }

      stopVoiceRecording()

      keepAwake(60000)
      this.startBusyTimeout()
      this.applyUiMode('processing', 'AGENT BUSY', 'Preparing audio...')

      // Allow recorder 250ms to flush voice_cmd.opus to /data
      setTimeout(() => {
        if (this.state.mode !== 'processing') return
        try {
          const st = statSync({ path: RECORD_FILE_NAME })
          if (!st || !st.size) {
            this.resetToIdle('EMPTY RECORDING')
            return
          }
          if (st.size > MAX_UPLOAD_BYTES) {
            this.resetToIdle(`TOO LONG (${Math.round(st.size / 1024)}KB)`)
            return
          }

          const buf = readFileSync({ path: RECORD_FILE_NAME })
          if (!buf || !buf.byteLength) {
            this.resetToIdle('EMPTY RECORDING')
            return
          }

          const kb = (buf.byteLength / 1024).toFixed(1)
          if (this.state.widgets.centerPrompt) {
            this.state.widgets.centerPrompt.setProperty(prop.TEXT, `Checking request... (${kb}KB)`)
          }

          const audioBase64 = arrayBufferToBase64(buf)
          const traceId = `w_${Date.now()}`

          try {
            this.request({
              method: 'SEND_VOICE_TURN',
              params: {
                audioBase64,
                fileName: RECORD_FILE_NAME,
                sessionId: this.state.sessionId,
                ttsEnabled: this.state.audioAutoPlay,
                traceId,
              },
            }).catch((err) => {
              this.clearBusyTimeout()
              allowSleep()
              this.applyUiMode('idle', 'PHONE UNREACHABLE', cleanDisplayText(String(err), 70))
            })
          } catch (bleErr) {
            this.clearBusyTimeout()
            allowSleep()
            this.applyUiMode('idle', 'OPEN ZEPP APP', 'BLE disconnected — retry')
          }
        } catch (fsErr) {
          this.clearBusyTimeout()
          allowSleep()
          this.applyUiMode('idle', 'READ FAILED', cleanDisplayText(String(fsErr), 70))
        }
      }, 250)
    },

    onCall(req) {
      if (!req) return
      if (req.method === 'AUDIO_DEBUG') {
        const msg = req.params && req.params.msg ? String(req.params.msg) : ''
        if (msg && this.state.mode === 'processing' && this.state.widgets.centerPrompt) {
          this.state.widgets.centerPrompt.setProperty(prop.TEXT, msg.slice(0, 32))
        }
        return
      }
      if (req.method !== 'ASSISTANT_REPLY') return

      const payload = req.params || {}
      this.clearBusyTimeout()

      const app = getApp()
      if (app && app.globalData) {
        if (payload.sessionId) app.globalData.sessionId = payload.sessionId
        app.globalData.lastReplyText = cleanDisplayText(payload.replyText || 'Done.', 260)
        app.globalData.lastStatus = payload.status || 'completed'
        app.globalData.lastTraceId = payload.traceId || ''
        app.globalData.pendingAction =
          payload.status === 'needs_confirmation' && payload.pendingAction
            ? payload.pendingAction
            : null
        app.globalData.pendingPlayPath = ''

        if (payload.audioBase64 && this.state.audioAutoPlay) {
          try {
            const mp3Buf = base64ToArrayBuffer(payload.audioBase64)
            writeFileSync({ path: 'reply.mp3', data: mp3Buf })
            app.globalData.pendingPlayPath = 'data://reply.mp3'
          } catch (e) {
            console.log('Save MP3 err:', e)
          }
        }
      }

      // If HITL confirmation needed AND audio is muted/missing, go straight to Step 05 (Blue Ring)
      if (
        payload.status === 'needs_confirmation' &&
        payload.pendingAction &&
        !(app && app.globalData && app.globalData.pendingPlayPath)
      ) {
        replace({ url: 'page/confirm' })
        return
      }

      // Transition to Step 04 (Green Ring Speaking & Transcription) — destroys RECORDER cleanly!
      replace({ url: 'page/playback' })
    },

    onDestroy() {
      this.stopRingAnim()
      if (this.state.timerHandle) {
        clearInterval(this.state.timerHandle)
        this.state.timerHandle = null
      }
      this.clearBusyTimeout()
      if (this.state.mode === 'listening') {
        stopVoiceRecording()
      }
      allowSleep()
      this.state.widgets = {}
    },
  })
)
