import { createWidget, widget, prop } from '@zos/ui'
import { replace, home } from '@zos/router'
import { rmSync } from '@zos/fs'
import { BasePage } from '@zeppos/zml/base-page'
import { COLORS, BG_FILL, RING_TRACK, RING_ACTIVE } from '../utils/theme'
import { cleanDisplayText } from '../utils/codec'
import { keepAwake, allowSleep } from '../utils/awake'
import {
  playAudioFile,
  stopActivePlayback,
  detachPlayerCallbacks,
} from '../utils/media'
import {
  PLAYBACK_BADGE,
  TRANSCRIPT_TEXT,
  PLAYBACK_FOOTER,
  BTN_NEW,
  BTN_EXIT,
} from './playback.r.layout'

function purgeTempFilesAndSession(resetSession) {
  const files = ['voice_cmd.opus', 'hitl_voice.opus', 'reply.opus', 'reply.mp3']
  for (let i = 0; i < files.length; i++) {
    try {
      rmSync({ path: files[i] })
    } catch (e) {}
  }
  const app = getApp()
  if (app && app.globalData) {
    app.globalData.pendingPlayPath = ''
    app.globalData.pendingAction = null
    app.globalData.lastReplyText = ''
    app.globalData.lastStatus = 'completed'
    app.globalData.startListeningOnLoad = false
    if (resetSession) {
      app.globalData.sessionId = ''
      app.globalData.userMutedOverride = false
      app.globalData.audioAutoPlay = true
    }
  }
}

/**
 * Steps 04 (Playback & Transcription - Green Ring) and 06 (End of Interaction - DONE / NEW / EXIT).
 * Delegates all playback to the shared Balance-safe `utils/media.js` controller:
 *  - Deferred stop()/release() outside PREPARE/COMPLETE callbacks
 *  - Zero double-release on NEW / EXIT / onDestroy
 */
Page(
  BasePage({
    state: {
      playCallbacks: null,
      startTimer: null,
      handoffTimer: null,
      widgets: {},
    },

    build() {
      const app = getApp()
      const gd = (app && app.globalData) || {}
      const replyText = cleanDisplayText(gd.lastReplyText || 'Done.', 240)
      const playPath = gd.pendingPlayPath || ''
      const hasPendingHitl = Boolean(gd.pendingAction)
      const isError = gd.lastStatus === 'error' || gd.lastStatus === 'budget_blocked'

      if (app && app.globalData) {
        app.globalData.pendingPlayPath = ''
      }

      createWidget(widget.FILL_RECT, BG_FILL)
      createWidget(widget.ARC, RING_TRACK)
      this.state.widgets.ringActive = createWidget(widget.ARC, {
        ...RING_ACTIVE,
        line_width: 12,
        color: isError ? COLORS.ringProcessing : COLORS.ringSpeaking,
      })

      this.state.widgets.badge = createWidget(widget.TEXT, {
        ...PLAYBACK_BADGE,
        color: isError ? COLORS.ringProcessing : COLORS.ringSpeaking,
        text: playPath ? 'SPEAKING' : isError ? 'ERROR' : 'DONE',
      })

      this.state.widgets.transcript = createWidget(widget.TEXT, {
        ...TRANSCRIPT_TEXT,
        text: replyText,
      })

      this.state.widgets.footer = createWidget(widget.TEXT, {
        ...PLAYBACK_FOOTER,
        text: playPath ? 'PLAYING AUDIO' : '',
      })

      if (playPath) {
        keepAwake(60000)
        this.state.startTimer = setTimeout(() => {
          this.state.startTimer = null
          this.startPlayback(playPath, hasPendingHitl)
        }, 250)
      } else if (hasPendingHitl) {
        this.transitionToConfirm()
      } else {
        this.showDoneControls(isError)
      }
    },

    startPlayback(filePath, hasPendingHitl) {
      const callbacks = {
        onComplete: () => {
          this.onPlaybackFinished(hasPendingHitl)
        },
        onError: () => {
          this.onPlaybackFinished(hasPendingHitl)
        },
      }
      this.state.playCallbacks = callbacks
      playAudioFile(filePath, callbacks)
    },

    onPlaybackFinished(hasPendingHitl) {
      if (hasPendingHitl) {
        this.transitionToConfirm()
        return
      }
      const app = getApp()
      const isError =
        app &&
        app.globalData &&
        (app.globalData.lastStatus === 'error' || app.globalData.lastStatus === 'budget_blocked')
      this.showDoneControls(Boolean(isError))
    },

    transitionToConfirm() {
      if (this.state.widgets.footer) {
        this.state.widgets.footer.setProperty(prop.TEXT, 'AUTHORIZE ACTION...')
      }
      this.state.handoffTimer = setTimeout(() => {
        this.state.handoffTimer = null
        stopActivePlayback()
        replace({ url: 'page/confirm' })
      }, 400)
    },

    showDoneControls(isError) {
      allowSleep()

      if (this.state.widgets.badge) {
        this.state.widgets.badge.setProperty(prop.MORE, {
          ...PLAYBACK_BADGE,
          color: isError ? COLORS.ringProcessing : COLORS.ringSpeaking,
          text: isError ? 'ERROR' : 'DONE',
        })
      }
      if (this.state.widgets.footer) {
        this.state.widgets.footer.setProperty(prop.TEXT, '')
      }

      if (!this.state.widgets.newBtn) {
        this.state.widgets.newBtn = createWidget(widget.BUTTON, {
          ...BTN_NEW,
          click_func: () => {
            stopActivePlayback()
            purgeTempFilesAndSession(true)
            replace({ url: 'page/index' })
          },
        })
      }
      if (!this.state.widgets.exitBtn) {
        this.state.widgets.exitBtn = createWidget(widget.BUTTON, {
          ...BTN_EXIT,
          click_func: () => {
            stopActivePlayback()
            purgeTempFilesAndSession(true)
            home()
          },
        })
      }
    },

    onDestroy() {
      if (this.state.startTimer) {
        clearTimeout(this.state.startTimer)
        this.state.startTimer = null
      }
      if (this.state.handoffTimer) {
        clearTimeout(this.state.handoffTimer)
        this.state.handoffTimer = null
      }
      detachPlayerCallbacks(this.state.playCallbacks)
      this.state.playCallbacks = null
      stopActivePlayback()
      allowSleep()
      this.state.widgets = {}
    },
  })
)
