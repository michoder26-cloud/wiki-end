// The ForceAtlas2 layout settles into a round ball, and the graph is fitted to the screen,
// so on a wide screen both sides stay empty and names (which run sideways) cover each other.
// Stretching the finished layout to the screen's shape gives the names that room.
// Measured on a 60-page wiki: about 24 overlapping name pairs before, about 7 after.

const MAX_STRETCH = 2
// Names are drawn to the right of their dot, and fitting the screen only counts the dots,
// so the width given to the dots leaves this much room for the outer names.
const NAME_ROOM_PX = 180

export function graphStretch(width: number, height: number): { x: number; y: number } {
  if (!(width > 0) || !(height > 0)) return { x: 1, y: 1 }
  const ratio = Math.max(width - NAME_ROOM_PX, 1) / height
  if (ratio >= 1) return { x: Math.min(ratio, MAX_STRETCH), y: 1 }
  return { x: 1, y: Math.min(1 / ratio, MAX_STRETCH) }
}
