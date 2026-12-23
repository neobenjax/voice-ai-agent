import { BaseSideService } from '@zeppos/zml/base-side'

function getConfig() {
  const backendUrl = (settings.settingsStorage.getItem('backendUrl') || 'http://localhost:8080')
    .trim()
    .replace(/\/+$/, '')
  const authToken = (settings.settingsStorage.getItem('authToken') || '').trim()
  const audioAutoPlay = settings.settingsStorage.getItem('audioAutoPlay') !== 'false'
  const autoListenAfterReply = settings.settingsStorage.getItem('autoListenAfterReply') === 'true'
  return { backendUrl, authToken, audioAutoPlay, autoListenAfterReply }
}

function parseBody(body) {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body)
    } catch {
      return { replyText: body }
    }
  }
  return body || {}
}

AppSideService(
  BaseSideService({
    onInit() {
      console.log('AI Assistant Side Service initialized')
    },

    async deliverReplyToWatch(data, cfg) {
      const hasError = Boolean(data && data.error)
      // Send text, HITL metadata, and compact MP3 base64 once over ZML (including confirmation prompts!)
      this.call({
        method: 'ASSISTANT_REPLY',
        params: {
          status: hasError ? 'error' : (data.status || 'completed'),
          traceId: data.traceId || '',
          sessionId: data.sessionId || '',
          replyText: data.replyText || data.error || 'Done.',
          pendingAction: data.pendingAction || null,
          audioBase64: cfg.audioAutoPlay && !hasError && data.audioBase64 ? data.audioBase64 : '',
        },
      })
    },

    async onRequest(req, res) {
      const cfg = getConfig()

      if (req.method === 'GET_SETTINGS') {
        res(null, {
          audioAutoPlay: cfg.audioAutoPlay,
          autoListenAfterReply: cfg.autoListenAfterReply,
        })
        return
      }

      if (req.method === 'SEND_VOICE_TURN') {
        const p = req.params || {}
        const traceId = p.traceId || `w_${Date.now()}`
        this.call({ method: 'AUDIO_DEBUG', params: { msg: 'Asking Gemini...' } })
        try {
          const response = await fetch({
            url: `${cfg.backendUrl}/api/voice-turn`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.authToken}`,
              'X-Trace-Id': traceId,
            },
            body: JSON.stringify({
              audioBase64: p.audioBase64 || '',
              fileName: p.fileName || 'voice_cmd.opus',
              sessionId: p.sessionId || '',
              pendingActionId: p.pendingActionId || '',
              ttsEnabled: p.ttsEnabled !== false,
            }),
          })
          const data = parseBody(response.body)
          await this.deliverReplyToWatch(data, cfg)
          // Return lightweight ack so audioBase64 is never sent twice over BLE
          res(null, { ok: true })
        } catch (err) {
          console.log('SEND_VOICE_TURN failed:', err)
          this.call({
            method: 'ASSISTANT_REPLY',
            params: {
              status: 'error',
              traceId,
              replyText: 'Could not reach backend server. Check Backend URL and Auth Token in Zepp Settings.',
            },
          })
          res('Backend voice request failed')
        }
        return
      }

      if (req.method === 'SEND_TEXT_TURN') {
        const p = req.params || {}
        const traceId = p.traceId || `txt_${Date.now()}`
        try {
          const response = await fetch({
            url: `${cfg.backendUrl}/api/text-turn`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.authToken}`,
              'X-Trace-Id': traceId,
            },
            body: JSON.stringify({
              text: p.text || '',
              sessionId: p.sessionId || '',
              ttsEnabled: p.ttsEnabled !== false,
            }),
          })
          const data = parseBody(response.body)
          await this.deliverReplyToWatch(data, cfg)
          res(null, { ok: true })
        } catch (err) {
          console.log('SEND_TEXT_TURN failed:', err)
          this.call({
            method: 'ASSISTANT_REPLY',
            params: {
              status: 'error',
              traceId,
              replyText: 'Could not reach backend server. Check Backend URL and Auth Token in Zepp Settings.',
            },
          })
          res('Backend request failed')
        }
        return
      }

      if (req.method === 'RESOLVE_HITL') {
        const p = req.params || {}
        const traceId = p.traceId || `hitl_${Date.now()}`
        try {
          const response = await fetch({
            url: `${cfg.backendUrl}/api/hitl/resolve`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.authToken}`,
              'X-Trace-Id': traceId,
            },
            body: JSON.stringify({
              actionId: p.actionId,
              decision: p.decision,
              ttsEnabled: p.ttsEnabled !== false,
            }),
          })
          const data = parseBody(response.body)
          const hasError = Boolean(data && data.error)
          // Return single response directly to confirm.js (including audioBase64 for follow-up confirm prompts)
          res(null, {
            status: hasError ? 'error' : (data.status || 'completed'),
            traceId: data.traceId || traceId,
            sessionId: data.sessionId || '',
            replyText: data.replyText || data.error || 'Done.',
            pendingAction: data.pendingAction || null,
            audioBase64: cfg.audioAutoPlay && !hasError && data.audioBase64 ? data.audioBase64 : '',
          })
        } catch (err) {
          res('HITL resolve request failed')
        }
        return
      }

      res('Unknown method')
    },

    onDestroy() {
      console.log('AI Assistant Side Service destroyed')
    },
  })
)
