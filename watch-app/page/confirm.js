import { createWidget, widget, prop } from '@zos/ui'
import { replace } from '@zos/router'
import { create, id } from '@zos/media'
import { writeFileSync, rmSync } from '@zos/fs'
import {
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
} from '@zos/display'
import { BasePage } from '@zeppos/zml/base-page'
import {
  CONFIRM_TITLE,
  CONFIRM_SUMMARY,
  BTN_CONFIRM,
  BTN_ALWAYS,
  BTN_CANCEL,
} from './confirm.r.layout'

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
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
      pendingAction: null,
      submitting: false,
      titleWidget: null,
      player: null,
      handoffTimer: null,
    },

    keepAwake(durationMs = 60000) {
      try {
        setPageBrightTime({ brightTime: durationMs })
        pauseDropWristScreenOff({ duration: durationMs })
      } catch (e) {}
    },

    allowSleep() {
      try {
        resetDropWristScreenOff()
        resetPageBrightTime()
      } catch (e) {}
    },

    build() {
      const app = getApp()
      const action = app && app.globalData ? app.globalData.pendingAction : null
      this.state.pendingAction = action

      this.state.titleWidget = createWidget(widget.TEXT, CONFIRM_TITLE)

      createWidget(widget.TEXT, {
        ...CONFIRM_SUMMARY,
        text: action ? action.summary : 'No pending action found.',
      })

      createWidget(widget.BUTTON, {
        ...BTN_CONFIRM,
        click_func: () => this.submitDecision('confirm'),
      })

      if (action && action.allowAlwaysApprove) {
        createWidget(widget.BUTTON, {
          ...BTN_ALWAYS,
          click_func: () => this.submitDecision('always_approve'),
        })
      }

      createWidget(widget.BUTTON, {
        ...BTN_CANCEL,
        click_func: () => this.submitDecision('cancel'),
      })

      // Play Gemini's spoken confirmation prompt, then automatically listen for Yes/No/Always
      if (app && app.globalData && app.globalData.pendingPlayPath) {
        const toPlay = app.globalData.pendingPlayPath
        app.globalData.pendingPlayPath = ''
        this.keepAwake(60000)
        setTimeout(() => {
          this.playConfirmationPrompt(toPlay)
        }, 300)
      }
    },

    playConfirmationPrompt(filePath) {
      try {
        const ply = create(id.PLAYER)
        if (!ply || typeof ply.prepare !== 'function') return
        this.state.player = ply
        if (typeof ply.setVolume === 'function') {
          try {
            ply.setVolume(90)
          } catch (e) {}
        }
        if (typeof ply.addEventListener === 'function' && ply.event) {
          ply.addEventListener(ply.event.PREPARE, (ok) => {
            if (ok) {
              ply.start()
            } else {
              this.state.player = null
            }
          })
          ply.addEventListener(ply.event.COMPLETE, () => {
            // Do NOT call ply.stop() inside COMPLETE (prevents RTOS reboot)
            this.state.player = null
            try {
              rmSync({ path: 'reply.mp3' })
            } catch (e) {}
            if (this.state.submitting || !this.state.pendingAction) return
            if (this.state.titleWidget) {
              this.state.titleWidget.setProperty(prop.TEXT, 'Opening mic...')
            }
            // Wait 800ms so RTOS finishes releasing PLAYER, then open hands-free 4s confirmation mic
            this.state.handoffTimer = setTimeout(() => {
              if (this.state.submitting || !this.state.pendingAction) return
              this.state.submitting = true
              const app = getApp()
              if (app && app.globalData) {
                app.globalData.voiceConfirmActionId = this.state.pendingAction.actionId
                app.globalData.autoConfirmRecordSec = 4
              }
              replace({ url: 'page/index' })
            }, 800)
          })
        }
        ply.setSource(ply.source.FILE, { file: filePath })
        ply.prepare()
      } catch (e) {
        console.log('Confirm audio play err:', e)
      }
    },

    submitDecision(decision) {
      if (this.state.submitting || !this.state.pendingAction) return
      if (this.state.handoffTimer) {
        clearTimeout(this.state.handoffTimer)
        this.state.handoffTimer = null
      }
      this.state.submitting = true
      this.keepAwake(60000)
      if (this.state.titleWidget) {
        this.state.titleWidget.setProperty(
          prop.TEXT,
          decision === 'cancel' ? 'Cancelling...' : 'Executing...'
        )
      }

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
          if (app && app.globalData) {
            if (res && res.sessionId) {
              app.globalData.sessionId = res.sessionId
            }
            if (res && res.audioBase64 && ttsEnabled) {
              try {
                const mp3Buf = base64ToArrayBuffer(res.audioBase64)
                writeFileSync({ path: 'reply.mp3', data: mp3Buf })
                app.globalData.pendingPlayPath = 'data://reply.mp3'
              } catch (e) {
                console.log('Save confirm MP3 err:', e)
              }
            }
            if (res && res.status === 'needs_confirmation' && res.pendingAction) {
              app.globalData.pendingAction = res.pendingAction
              app.globalData.lastReplyText = res.replyText || res.pendingAction.summary
              replace({ url: 'page/confirm' })
              return
            }

            app.globalData.pendingAction = null
            if (res && res.replyText) {
              app.globalData.lastReplyText = res.replyText
            }
          }
          replace({ url: 'page/index' })
        })
        .catch(() => {
          this.state.submitting = false
          if (this.state.titleWidget) {
            this.state.titleWidget.setProperty(prop.TEXT, 'Failed — retry')
          }
        })
    },

    onDestroy() {
      if (this.state.handoffTimer) {
        clearTimeout(this.state.handoffTimer)
        this.state.handoffTimer = null
      }
      this.state.player = null
      this.allowSleep()
    },
  })
)
