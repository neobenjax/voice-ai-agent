import { BaseApp } from '@zeppos/zml/base-app'

App(
  BaseApp({
    globalData: {
      sessionId: '',
      lastReplyText: '',
      pendingAction: null,
      audioAutoPlay: true,
    },
    onCreate() {
      console.log('Amazfit AI Voice Assistant app created')
    },
    onDestroy() {
      console.log('Amazfit AI Voice Assistant app destroyed')
    },
  })
)
