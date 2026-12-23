import { align, text_style } from '@zos/ui'
import { COLORS } from '../utils/theme'

export const PLAYBACK_BADGE = {
  x: 80,
  y: 44,
  w: 320,
  h: 34,
  color: COLORS.ringSpeaking,
  text_size: 22,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'SPEAKING',
}

export const TRANSCRIPT_TEXT = {
  x: 48,
  y: 96,
  w: 384,
  h: 220,
  color: COLORS.onBackground,
  text_size: 24,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text_style: text_style.WRAP,
  text: '',
}

export const PLAYBACK_FOOTER = {
  x: 80,
  y: 332,
  w: 320,
  h: 32,
  color: COLORS.ringSpeaking,
  text_size: 18,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'PLAYING AUDIO',
}

// Step 06 · End of Interaction buttons (hidden while audio is playing, revealed on DONE)
export const BTN_NEW = {
  x: 74,
  y: 344,
  w: 158,
  h: 64,
  radius: 32,
  normal_color: COLORS.primaryContainer,
  press_color: COLORS.primaryPress,
  color: COLORS.white,
  text_size: 22,
  text: 'NEW',
}

export const BTN_EXIT = {
  x: 248,
  y: 344,
  w: 158,
  h: 64,
  radius: 32,
  normal_color: COLORS.surfaceHigh,
  press_color: COLORS.surfaceHighest,
  color: COLORS.onBackground,
  text_size: 22,
  text: 'EXIT',
}
