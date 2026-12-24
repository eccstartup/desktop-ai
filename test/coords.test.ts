import { describe, expect, it } from 'vitest'
import { pixelToPoint, relativeToPoint, toPoints } from '../src/main/agent/coords'
import type { ScreenMap } from '../src/shared/types'

const full: ScreenMap = {
  pixelWidth: 3024,
  pixelHeight: 1964,
  screenWidth: 1512,
  screenHeight: 982,
  originX: 0,
  originY: 0
}

describe('desktop click coordinates', () => {
  it('maps relative coordinates on a Retina screenshot to screen points', () => {
    expect(toPoints({ rx: 0.4237, ry: 0.3652 }, full)).toEqual([641, 359])
  })

  it('maps relative coordinates into a secondary display with an offset', () => {
    const secondary: ScreenMap = {
      ...full,
      originX: -1920,
      originY: 120
    }
    expect(relativeToPoint(0.25, 0.5, secondary)).toEqual([-1542, 611])
  })

  it('does not round relative coords to a coarse percentage grid', () => {
    // 0.4237 * 1512 = 640.63, which is 641 rather than 0.42 * 1512 = 635.
    const [x] = relativeToPoint(0.4237, 0, full)
    expect(x).toBe(641)
    expect(x).not.toBe(relativeToPoint(0.42, 0, full)[0])
  })

  it('keeps the last pixel inside the current screen', () => {
    expect(relativeToPoint(1, 1, full)).toEqual([1511, 981])
    expect(relativeToPoint(-1, 2, full)).toEqual([0, 981])
  })

  it('uses absolute pixels from the current screenshot when rx/ry are absent', () => {
    expect(pixelToPoint(1512, 982, full)).toEqual([756, 491])
    expect(toPoints({ x: 1512, y: 982 }, full)).toEqual([756, 491])
  })

  it('follows a zoomed region observation view', () => {
    const zoomed: ScreenMap = {
      pixelWidth: 1200,
      pixelHeight: 800,
      screenWidth: 300,
      screenHeight: 200,
      originX: 600,
      originY: 400
    }
    expect(relativeToPoint(0.5, 0.5, zoomed)).toEqual([750, 500])
    expect(relativeToPoint(0.25, 0.25, zoomed)).toEqual([675, 450])
    // x/y are pixels relative to the zoomed image, not to the original screenshot.
    expect(pixelToPoint(600, 400, zoomed)).toEqual([750, 500])
  })

  it('prefers relative coordinates when both rx/ry and x/y are supplied', () => {
    expect(toPoints({ rx: 0.25, ry: 0.25, x: 0, y: 0 }, full)).toEqual([378, 246])
  })
})
