import { align, text_style } from '@zos/ui'
import { COLORS } from '../utils/theme'

export const CONFIRM_BADGE = {
  x: 80,
  y: 34,
  w: 320,
  h: 30,
  color: COLORS.outline,
  text_size: 20,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'REVIEW ACTION',
}

export const CONFIRM_SUMMARY = {
  x: 48,
  y: 68,
  w: 384,
  h: 112,
  color: COLORS.onBackground,
  text_size: 22,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text_style: text_style.WRAP,
  text: '',
}

// Stitch Screen 05 · button-primary (#B7C4FF fill, #002682 text)
export const BTN_APPROVE = {
  x: 96,
  y: 190,
  w: 288,
  h: 54,
  radius: 27,
  normal_color: COLORS.primary,
  press_color: COLORS.onPrimaryContainer,
  color: 0x002682,
  text_size: 22,
  text: 'APPROVE',
}

// Stitch Screen 05 · button-secondary (#282932 fill, #E2E1ED text)
export const BTN_ALWAYS = {
  x: 96,
  y: 254,
  w: 288,
  h: 52,
  radius: 26,
  normal_color: COLORS.surfaceHigh,
  press_color: COLORS.surfaceHighest,
  color: COLORS.onBackground,
  text_size: 19,
  text: 'ALWAYS APPROVE',
}

// Stitch Screen 05 · button-destructive (#93000A fill, #FFDAD6 text)
export const BTN_CANCEL = {
  x: 96,
  y: 316,
  w: 288,
  h: 52,
  radius: 26,
  normal_color: COLORS.errorContainer,
  press_color: COLORS.errorPress,
  color: COLORS.onErrorContainer,
  text_size: 21,
  text: 'CANCEL',
}

// Stitch Screen 05 · centered Stop Listening button at bottom
export const BTN_STOP_MIC = {
  x: 165,
  y: 382,
  w: 150,
  h: 44,
  radius: 22,
  normal_color: COLORS.surfaceHigh,
  press_color: COLORS.surfaceHighest,
  color: COLORS.onSurfaceVariant,
  text_size: 17,
  text: 'STOP MIC',
}
