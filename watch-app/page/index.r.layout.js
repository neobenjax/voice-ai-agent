import { align, text_style } from '@zos/ui'
import { COLORS } from '../utils/theme'

export const TOP_BADGE = {
  x: 80,
  y: 44,
  w: 320,
  h: 34,
  color: COLORS.outline,
  text_size: 22,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'AETHER AI',
}

export const CENTER_PROMPT = {
  x: 56,
  y: 86,
  w: 368,
  h: 64,
  color: COLORS.onSurfaceVariant,
  text_size: 22,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text_style: text_style.WRAP,
  text: 'Voice Assistant',
}

// Centered circular Push-to-Talk trigger (Steps 01 & 02)
export const HERO_MIC_BUTTON = {
  x: 158,
  y: 162,
  w: 164,
  h: 164,
  radius: 82,
  normal_color: COLORS.primaryContainer,
  press_color: COLORS.primaryPress,
  color: COLORS.white,
  text_size: 30,
  text: 'TALK',
}

export const SUB_LABEL = {
  x: 80,
  y: 342,
  w: 320,
  h: 34,
  color: COLORS.onBackground,
  text_size: 22,
  align_h: align.CENTER_H,
  align_v: align.CENTER_V,
  text: 'TAP TO SPEAK',
}

export const BOTTOM_PILL_BUTTON = {
  x: 150,
  y: 392,
  w: 180,
  h: 46,
  radius: 23,
  normal_color: COLORS.surfaceHigh,
  press_color: COLORS.surfaceHighest,
  color: COLORS.onSurfaceVariant,
  text_size: 18,
  text: 'AUDIO: ON',
}
