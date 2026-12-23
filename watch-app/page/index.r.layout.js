import { align, text_style } from '@zos/ui'

export const HEADER_STATUS = {
  x: 60,
  y: 34,
  w: 360,
  h: 36,
  color: 0x38bdf8,
  text_size: 26,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'Ready to listen',
}

export const TIMER_TEXT = {
  x: 120,
  y: 72,
  w: 240,
  h: 28,
  color: 0x94a3b8,
  text_size: 20,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'Tap Mic (max 25s)',
}

export const REPLY_TEXT = {
  x: 44,
  y: 108,
  w: 392,
  h: 170,
  color: 0xf8fafc,
  text_size: 24,
  align_h: align.CENTER_H,
  align_v: align.TOP,
  text_style: text_style.WRAP,
  text: 'Ask anything or give a Google Workspace command.',
}

export const MIC_BUTTON = {
  x: 130,
  y: 294,
  w: 220,
  h: 72,
  radius: 36,
  normal_color: 0x0284c7,
  press_color: 0x0369a1,
  color: 0xffffff,
  text_size: 28,
  text: 'TALK',
}

export const MUTE_BUTTON = {
  x: 70,
  y: 382,
  w: 160,
  h: 54,
  radius: 27,
  normal_color: 0x1e293b,
  press_color: 0x334155,
  color: 0x38bdf8,
  text_size: 20,
  text: 'AUDIO: ON',
}

export const NEW_CHAT_BUTTON = {
  x: 250,
  y: 382,
  w: 160,
  h: 54,
  radius: 27,
  normal_color: 0x1e293b,
  press_color: 0x334155,
  color: 0xe2e8f0,
  text_size: 20,
  text: 'NEW CHAT',
}
