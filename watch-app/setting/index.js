AppSettingsPage({
  build(props) {
    const backendUrl = props.settingsStorage.getItem('backendUrl') || 'http://localhost:8080'
    const authToken = props.settingsStorage.getItem('authToken') || ''
    const audioAutoPlay = props.settingsStorage.getItem('audioAutoPlay') !== 'false'
    const autoListenAfterReply = props.settingsStorage.getItem('autoListenAfterReply') === 'true'

    return Section(
      {
        style: {
          padding: '16px',
          backgroundColor: '#0f172a',
          color: '#f8fafc',
          minHeight: '100vh',
        },
      },
      [
        Text(
          {
            bold: true,
            style: { fontSize: '20px', marginBottom: '12px', display: 'block', color: '#38bdf8' },
          },
          'Amazfit AI Voice Assistant'
        ),
        Text(
          { style: { fontSize: '13px', marginBottom: '16px', display: 'block', color: '#94a3b8' } },
          'Configure your personal Gemini + Google Workspace backend URL and shared auth token.'
        ),
        TextInput({
          label: 'Backend URL (HTTPS or LAN)',
          placeholder: 'https://your-cloud-run-url.run.app',
          value: backendUrl,
          onChange: (val) => {
            props.settingsStorage.setItem('backendUrl', String(val || '').trim().replace(/\/+$/, ''))
          },
        }),
        TextInput({
          label: 'APP_AUTH_TOKEN (Bearer Secret)',
          placeholder: 'Enter APP_AUTH_TOKEN from backend/.env',
          value: authToken,
          onChange: (val) => {
            props.settingsStorage.setItem('authToken', String(val || '').trim())
          },
        }),
        Toggle({
          label: 'Auto-Play Audio Replies on Speaker',
          value: audioAutoPlay,
          onChange: (checked) => {
            props.settingsStorage.setItem('audioAutoPlay', checked ? 'true' : 'false')
          },
        }),
        Toggle({
          label: 'Conversational Auto-Listen After Playback',
          value: autoListenAfterReply,
          onChange: (checked) => {
            props.settingsStorage.setItem('autoListenAfterReply', checked ? 'true' : 'false')
          },
        }),
        Text(
          { style: { fontSize: '12px', marginTop: '16px', display: 'block', color: '#94a3b8' } },
          'Tip: Open <Backend URL>/dashboard?token=<APP_AUTH_TOKEN> in your browser to view API logs, traces, budget spend, and manage Always-Approve HITL rules.'
        ),
      ]
    )
  },
})
