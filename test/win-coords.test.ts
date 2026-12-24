import { describe, expect, it } from 'vitest'
import { toPhysicalPoint } from '../src/main/platform/win/coords'
import type { ScreenMap } from '../src/shared/types'

describe('Windows physical click coordinates', () => {
  const map: ScreenMap = {
    pixelWidth: 2560,
    pixelHeight: 1440,
    screenWidth: 1707,
    screenHeight: 960,
    originX: 0,
    originY: 0
  }
  const rect = { x: 0, y: 0, width: 2560, height: 1440 }

  it('maps a relative point directly in physical pixels at 150% scaling', () => {
    // Rounding the DIP coordinate first (0.5 * 1707 -> 854 DIP -> 1281 px) would
    // shift every click by a pixel. Map the 0..1 value straight into the physical rect.
    expect(toPhysicalPoint({ rx: 0.5, ry: 0.5 }, map, rect)).toEqual([1280, 720])
    expect(toPhysicalPoint({ rx: 0.4237, ry: 0.3652 }, map, rect)).toEqual([1085, 526])
  })

  it('uses the current observation image pixels for legacy x/y values', () => {
    expect(toPhysicalPoint({ x: 1280, y: 720 }, map, rect)).toEqual([1280, 720])
  })

  it('supports a monitor to the left of the primary (negative origin)', () => {
    const leftMap: ScreenMap = {
      pixelWidth: 1920,
      pixelHeight: 1080,
      screenWidth: 1920,
      screenHeight: 1080,
      originX: -1920,
      originY: 0
    }
    const leftRect = { x: -1920, y: 0, width: 1920, height: 1080 }
    expect(toPhysicalPoint({ rx: 0.25, ry: 0.5 }, leftMap, leftRect)).toEqual([-1440, 540])
    expect(toPhysicalPoint({ rx: 1, ry: 1 }, leftMap, leftRect)).toEqual([-1, 1079])
  })

  it('works inside a zoomed region view', () => {
    const zoomed: ScreenMap = {
      pixelWidth: 1200,
      pixelHeight: 800,
      screenWidth: 300,
      screenHeight: 200,
      originX: 600,
      originY: 400
    }
    const zoomRect = { x: 1200, y: 800, width: 600, height: 400 }
    expect(toPhysicalPoint({ rx: 0.5, ry: 0.5 }, zoomed, zoomRect)).toEqual([1500, 1000])
    expect(toPhysicalPoint({ x: 600, y: 400 }, zoomed, zoomRect)).toEqual([1500, 1000])
  })
})
