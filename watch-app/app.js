import { BaseApp } from '@zeppos/zml/base-app'

App(
  BaseApp({
    globalData: {
      sessionId: '',
      lastReplyText: '',
      lastStatus: 'completed',
      lastTraceId: '',
      pendingAction: null,
      pendingPlayPath: '',
      audioAutoPlay: true,
      userMutedOverride: false,
      autoListenAfterReply: false,
      startListeningOnLoad: false,
    },
    onCreate() {
      console.log('Aether Watch AI app created')
    },
    onDestroy() {
      console.log('Aether Watch AI app destroyed')
    },
  })
)
