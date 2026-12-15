import { describe, expect, it } from "vitest"
import { graphStretch } from "./graph-stretch"

describe("graphStretch", () => {
  it("widens the picture on a wide screen so names have room side by side", () => {
    expect(graphStretch(1380, 800)).toEqual({ x: 1.5, y: 1 })
  })

  it("never stretches more than twice", () => {
    expect(graphStretch(1600, 560)).toEqual({ x: 2, y: 1 })
  })

  it("makes the picture taller on a tall screen", () => {
    expect(graphStretch(580, 600)).toEqual({ x: 1, y: 1.5 })
  })

  it("leaves a square screen as it is", () => {
    expect(graphStretch(880, 700)).toEqual({ x: 1, y: 1 })
  })

  it("keeps room on the right for the names of the outer dots", () => {
    // names are drawn to the right of their dot; a full stretch put the last ones past the edge
    expect(graphStretch(1260, 640).x).toBeCloseTo(1080 / 640, 5)
  })

  it("leaves the picture alone when the size is not known yet", () => {
    expect(graphStretch(0, 600)).toEqual({ x: 1, y: 1 })
    expect(graphStretch(800, 0)).toEqual({ x: 1, y: 1 })
    expect(graphStretch(Number.NaN, 600)).toEqual({ x: 1, y: 1 })
  })
})
