import {
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
} from '@zos/display'

export function keepAwake(durationMs = 60000) {
  try {
    setPageBrightTime({ brightTime: durationMs })
  } catch (e) {}
  try {
    pauseDropWristScreenOff({ duration: durationMs })
  } catch (e) {}
}

export function allowSleep() {
  try {
    resetDropWristScreenOff()
  } catch (e) {}
  try {
    resetPageBrightTime()
  } catch (e) {}
}
