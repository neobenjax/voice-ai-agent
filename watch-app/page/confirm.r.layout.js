import { align, text_style } from '@zos/ui'

export const CONFIRM_TITLE = {
  x: 60,
  y: 36,
  w: 360,
  h: 36,
  color: 0xfbbf24,
  text_size: 26,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'Confirm Action',
}

export const CONFIRM_SUMMARY = {
  x: 46,
  y: 84,
  w: 388,
  h: 144,
  color: 0xf8fafc,
  text_size: 24,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text_style: text_style.WRAP,
  text: '',
}

export const BTN_CONFIRM = {
  x: 90,
  y: 240,
  w: 300,
  h: 58,
  radius: 29,
  normal_color: 0x16a34a,
  press_color: 0x15803d,
  color: 0xffffff,
  text_size: 24,
  text: 'CONFIRM',
}

export const BTN_ALWAYS = {
  x: 90,
  y: 310,
  w: 300,
  h: 58,
  radius: 29,
  normal_color: 0x0284c7,
  press_color: 0x0369a1,
  color: 0xffffff,
  text_size: 22,
  text: 'ALWAYS APPROVE',
}

export const BTN_CANCEL = {
  x: 90,
  y: 380,
  w: 300,
  h: 56,
  radius: 28,
  normal_color: 0x7f1d1d,
  press_color: 0x991b1b,
  color: 0xfca5a5,
  text_size: 22,
  text: 'CANCEL',
}
