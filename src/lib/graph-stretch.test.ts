import { describe, expect, it } from "vitest"
import { graphStretch } from "./graph-stretch"

describe("graphStretch", () => {
  it("widens the picture on a wide screen so names have room side by side", () => {
    expect(graphStretch(1200, 800)).toEqual({ x: 1.5, y: 1 })
  })

  it("never stretches more than twice", () => {
    expect(graphStretch(1260, 560)).toEqual({ x: 2, y: 1 })
  })

  it("makes the picture taller on a tall screen", () => {
    expect(graphStretch(400, 600)).toEqual({ x: 1, y: 1.5 })
  })

  it("leaves a square screen as it is", () => {
    expect(graphStretch(700, 700)).toEqual({ x: 1, y: 1 })
  })

  it("leaves the picture alone when the size is not known yet", () => {
    expect(graphStretch(0, 600)).toEqual({ x: 1, y: 1 })
    expect(graphStretch(800, 0)).toEqual({ x: 1, y: 1 })
    expect(graphStretch(Number.NaN, 600)).toEqual({ x: 1, y: 1 })
  })
})
