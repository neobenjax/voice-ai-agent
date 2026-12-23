import { createWidget, widget, prop } from '@zos/ui'
import { replace } from '@zos/router'
import { readFileSync, writeFileSync, statSync } from '@zos/fs'
import { BasePage } from '@zeppos/zml/base-page'
import { COLORS, BG_FILL, RING_TRACK, RING_ACTIVE } from '../utils/theme'
import { arrayBufferToBase64, base64ToArrayBuffer, cleanDisplayText } from '../utils/codec'
import { keepAwake, allowSleep } from '../utils/awake'
import { startVoiceRecording, stopVoiceRecording } from '../utils/media'
import {
  CONFIRM_BADGE,
  CONFIRM_SUMMARY,
  BTN_APPROVE,
  BTN_ALWAYS,
  BTN_CANCEL,
  BTN_STOP_MIC,
} from './confirm.r.layout'

const MIC_DELAY_MS = 2500
const VOICE_CONFIRM_SECONDS = 5
const CONFIRM_FILE_NAME = 'hitl_voice.opus'
const CONFIRM_FILE_PATH = `data://${CONFIRM_FILE_NAME}`

/**
 * Step 05 · HITL Authorization (Aether Watch AI).
 * - Starts with neutral ring ("REVIEW ACTION") for 2.5s so the user can read first.
 * - After 2.5s, activates glowing Blue Ring ("VOICE READY") & opens mic in-place on this screen.
 * - Tapping APPROVE / ALWAYS APPROVE / CANCEL always takes immediate priority.
 * - Tapping STOP MIC closes the mic without sending so the user can tap manually.
 */
Page(
  BasePage({
    state: {
      pendingAction: null,
      submitting: false,
      isRecording: false,
      micStoppedByUser: false,
      secondsLeft: VOICE_CONFIRM_SECONDS,
      startMicTimer: null,
      countdownTimer: null,
      ringAnimHandle: null,
      ringPulseBig: false,
      ringAngle: 0,
      widgets: {},
    },

    build() {
      const app = getApp()
      const action = app && app.globalData ? app.globalData.pendingAction : null
      this.state.pendingAction = action

      keepAwake(60000)

      createWidget(widget.FILL_RECT, BG_FILL)
      createWidget(widget.ARC, RING_TRACK)
      // Start with calm neutral ring for the initial 2.5s reading window
      this.state.widgets.ringActive = createWidget(widget.ARC, {
        ...RING_ACTIVE,
        color: COLORS.ringIdle,
      })

      this.state.widgets.badge = createWidget(widget.TEXT, CONFIRM_BADGE)

      createWidget(widget.TEXT, {
        ...CONFIRM_SUMMARY,
        text: action ? cleanDisplayText(action.summary, 110) : 'No pending action found.',
      })

      createWidget(widget.BUTTON, {
        ...BTN_APPROVE,
        click_func: () => this.submitTapDecision('confirm'),
      })

      if (action && action.allowAlwaysApprove) {
        createWidget(widget.BUTTON, {
          ...BTN_ALWAYS,
          click_func: () => this.submitTapDecision('always_approve'),
        })
      }

      createWidget(widget.BUTTON, {
        ...BTN_CANCEL,
        click_func: () => this.submitTapDecision('cancel'),
      })

      this.state.widgets.stopMicBtn = createWidget(widget.BUTTON, {
        ...BTN_STOP_MIC,
        click_func: () => this.onStopMicTap(),
      })

      // Activate Blue Ring + hands-free mic after 2.5s so user can read the prompt first
      if (action) {
        this.state.startMicTimer = setTimeout(() => {
          if (!this.state.submitting && !this.state.micStoppedByUser) {
            this.startHandsFreeConfirmMic()
          }
        }, MIC_DELAY_MS)
      }
    },

    stopRingAnim() {
      if (this.state.ringAnimHandle) {
        clearInterval(this.state.ringAnimHandle)
        this.state.ringAnimHandle = null
      }
    },

    setNeutralRing(label) {
      this.stopRingAnim()
      if (this.state.widgets.ringActive) {
        this.state.widgets.ringActive.setProperty(prop.MORE, {
          ...RING_ACTIVE,
          start_angle: 0,
          end_angle: 360,
          line_width: 10,
          color: COLORS.ringIdle,
        })
      }
      if (this.state.widgets.badge && label) {
        this.state.widgets.badge.setProperty(prop.MORE, {
          ...CONFIRM_BADGE,
          color: COLORS.outline,
          text: label,
        })
      }
    },

    startBluePulse() {
      this.stopRingAnim()
      this.state.ringPulseBig = false
      if (this.state.widgets.ringActive) {
        this.state.widgets.ringActive.setProperty(prop.MORE, {
          ...RING_ACTIVE,
          start_angle: 0,
          end_angle: 360,
          line_width: 12,
          color: COLORS.ringListening,
        })
      }
      this.state.ringAnimHandle = setInterval(() => {
        this.state.ringPulseBig = !this.state.ringPulseBig
        if (this.state.widgets.ringActive) {
          this.state.widgets.ringActive.setProperty(prop.MORE, {
            ...RING_ACTIVE,
            start_angle: 0,
            end_angle: 360,
            line_width: this.state.ringPulseBig ? 14 : 9,
            color: COLORS.ringListening,
          })
        }
      }, 650)
    },

    startRedProcessingRing(label) {
      this.stopRingAnim()
      this.state.ringAngle = 0
      if (this.state.widgets.badge) {
        this.state.widgets.badge.setProperty(prop.MORE, {
          ...CONFIRM_BADGE,
          color: COLORS.ringProcessing,
          text: label || 'PROCESSING...',
        })
      }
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
    },

    stopVoiceCapture() {
      if (this.state.startMicTimer) {
        clearTimeout(this.state.startMicTimer)
        this.state.startMicTimer = null
      }
      if (this.state.countdownTimer) {
        clearInterval(this.state.countdownTimer)
        this.state.countdownTimer = null
      }
      if (this.state.isRecording) {
        stopVoiceRecording()
      }
      this.state.isRecording = false
    },

    onStopMicTap() {
      if (this.state.submitting) return
      // Toggle: if mic is currently stopped, reopen it with the Blue Ring!
      if (this.state.micStoppedByUser) {
        this.state.micStoppedByUser = false
        if (this.state.widgets.stopMicBtn) {
          this.state.widgets.stopMicBtn.setProperty(prop.MORE, {
            ...BTN_STOP_MIC,
            color: COLORS.onSurfaceVariant,
            text: 'STOP MIC',
          })
        }
        this.startHandsFreeConfirmMic()
        return
      }
      // Otherwise stop/mute the mic so the user can tap an option manually
      this.state.micStoppedByUser = true
      this.stopVoiceCapture()
      this.setNeutralRing('TAP AN OPTION')
      if (this.state.widgets.stopMicBtn) {
        this.state.widgets.stopMicBtn.setProperty(prop.MORE, {
          ...BTN_STOP_MIC,
          color: COLORS.primary,
          text: 'OPEN MIC',
        })
      }
    },

    startHandsFreeConfirmMic() {
      const res = startVoiceRecording(CONFIRM_FILE_NAME, CONFIRM_FILE_PATH)
      if (!res.ok) {
        console.log('Hands-free confirm mic err:', res.error)
        this.setNeutralRing('TAP AN OPTION')
        return
      }
      this.state.isRecording = true
      this.state.secondsLeft = VOICE_CONFIRM_SECONDS

      this.startBluePulse()
      if (this.state.widgets.badge) {
        this.state.widgets.badge.setProperty(prop.MORE, {
          ...CONFIRM_BADGE,
          color: COLORS.ringListening,
          text: `VOICE READY (${this.state.secondsLeft}s)`,
        })
      }

      this.state.countdownTimer = setInterval(() => {
        if (this.state.submitting || this.state.micStoppedByUser) return
        this.state.secondsLeft -= 1
        if (this.state.secondsLeft > 0) {
          if (this.state.widgets.badge) {
            this.state.widgets.badge.setProperty(
              prop.TEXT,
              `VOICE READY (${this.state.secondsLeft}s)`
            )
          }
        } else {
          this.finishHandsFreeConfirmMic()
        }
      }, 1000)
    },

    finishHandsFreeConfirmMic() {
      if (this.state.submitting || this.state.micStoppedByUser || !this.state.pendingAction) return
      this.state.submitting = true
      this.stopVoiceCapture()
      this.startRedProcessingRing('CHECKING VOICE...')

      const app = getApp()
      const gd = (app && app.globalData) || {}
      const ttsEnabled = gd.audioAutoPlay !== false

      setTimeout(() => {
        try {
          const st = statSync({ path: CONFIRM_FILE_NAME })
          if (!st || !st.size) {
            this.state.submitting = false
            this.setNeutralRing('TAP AN OPTION')
            return
          }

          const buf = readFileSync({ path: CONFIRM_FILE_NAME })
          const audioBase64 = arrayBufferToBase64(buf)

          this.request({
            method: 'SEND_VOICE_TURN',
            params: {
              audioBase64,
              fileName: CONFIRM_FILE_NAME,
              sessionId: gd.sessionId || '',
              pendingActionId: this.state.pendingAction.actionId,
              ttsEnabled,
              traceId: `vhitl_${Date.now()}`,
            },
          }).catch(() => {
            this.state.submitting = false
            this.setNeutralRing('FAILED — TAP OPTION')
          })
        } catch (e) {
          this.state.submitting = false
          this.setNeutralRing('TAP AN OPTION')
        }
      }, 250)
    },

    submitTapDecision(decision) {
      if (this.state.submitting || !this.state.pendingAction) return
      this.state.submitting = true
      this.state.micStoppedByUser = true
      this.stopVoiceCapture()
      keepAwake(60000)
      this.startRedProcessingRing(decision === 'cancel' ? 'CANCELLING...' : 'EXECUTING...')

      const app = getApp()
      const ttsEnabled = !(app && app.globalData && app.globalData.audioAutoPlay === false)

      this.request({
        method: 'RESOLVE_HITL',
        params: {
          actionId: this.state.pendingAction.actionId,
          decision,
          ttsEnabled,
          traceId: `hitl_${Date.now()}`,
        },
      })
        .then((res) => {
          this.handleBackendResult(res, ttsEnabled)
        })
        .catch(() => {
          this.state.submitting = false
          this.setNeutralRing('FAILED — RETRY')
        })
    },

    onCall(req) {
      if (!req || req.method !== 'ASSISTANT_REPLY') return
      const app = getApp()
      const ttsEnabled = !(app && app.globalData && app.globalData.audioAutoPlay === false)
      this.handleBackendResult(req.params || {}, ttsEnabled)
    },

    handleBackendResult(res, ttsEnabled) {
      const app = getApp()
      if (app && app.globalData) {
        if (res && res.sessionId) app.globalData.sessionId = res.sessionId
        app.globalData.lastReplyText = cleanDisplayText((res && res.replyText) || 'Done.', 260)
        app.globalData.lastStatus = (res && res.status) || 'completed'
        app.globalData.lastTraceId = (res && res.traceId) || ''
        app.globalData.pendingAction =
          res && res.status === 'needs_confirmation' && res.pendingAction
            ? res.pendingAction
            : null
        app.globalData.pendingPlayPath = ''

        if (res && res.audioBase64 && ttsEnabled) {
          try {
            const mp3Buf = base64ToArrayBuffer(res.audioBase64)
            writeFileSync({ path: 'reply.mp3', data: mp3Buf })
            app.globalData.pendingPlayPath = 'data://reply.mp3'
          } catch (e) {
            console.log('Save confirm MP3 err:', e)
          }
        }
      }

      // If another confirmation is needed and muted, reload confirm; else speak on Step 04
      if (
        res &&
        res.status === 'needs_confirmation' &&
        res.pendingAction &&
        !(app && app.globalData && app.globalData.pendingPlayPath)
      ) {
        replace({ url: 'page/confirm' })
        return
      }

      replace({ url: 'page/playback' })
    },

    onDestroy() {
      this.stopRingAnim()
      this.stopVoiceCapture()
      allowSleep()
      this.state.widgets = {}
    },
  })
)
