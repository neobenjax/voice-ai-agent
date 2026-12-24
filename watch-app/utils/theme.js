/**
 * Aether Watch AI — Design System Tokens (Amazfit Balance 480x480 AMOLED)
 * Translated from Stitch project 3139330864665631871 DESIGN.md
 */

export const COLORS = {
  // Peripheral status rings
  ringIdle: 0x282932,
  ringListening: 0x2f81f7,
  ringProcessing: 0xf85149,
  ringSpeaking: 0x2ea043,

  // Surfaces
  background: 0x11131b,
  surfaceLowest: 0x0c0e16,
  surfaceLow: 0x1a1b23,
  surfaceContainer: 0x1e1f27,
  surfaceHigh: 0x282932,
  surfaceHighest: 0x33343d,

  // Typography & foregrounds
  onBackground: 0xe2e1ed,
  onSurfaceVariant: 0xc4c5d7,
  outline: 0x8e90a0,

  // Semantic accents
  primary: 0xb7c4ff,
  primaryContainer: 0x1d4ed8,
  primaryPress: 0x1e40af,
  onPrimaryContainer: 0xcad3ff,

  secondaryContainer: 0x35437b,
  secondaryPress: 0x283566,

  approve: 0x2ea043,
  approvePress: 0x238636,

  error: 0xffb4ab,
  errorContainer: 0x93000a,
  errorPress: 0x7a0008,
  onErrorContainer: 0xffdad6,

  white: 0xffffff,
}

export const SCREEN = {
  size: 480,
  center: 240,
}

export const BG_FILL = {
  x: 0,
  y: 0,
  w: 480,
  h: 480,
  color: COLORS.background,
}

export const RING_TRACK = {
  x: 8,
  y: 8,
  w: 464,
  h: 464,
  start_angle: 0,
  end_angle: 360,
  line_width: 10,
  color: COLORS.ringIdle,
}

export const RING_ACTIVE = {
  x: 8,
  y: 8,
  w: 464,
  h: 464,
  start_angle: 0,
  end_angle: 360,
  line_width: 10,
  color: COLORS.ringIdle,
}
