/**
 * Windows-1252 decoding that does not depend on the runtime: Node's
 * TextDecoder("windows-1252") keeps 0x80-0x9F as C1 controls, browsers map
 * them to € ‚ ƒ „ … and so on (WHATWG). This follows the WHATWG table.
 */
const HIGH = "€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ"

export function decodeCp1252(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 0x2000) {
    const chunk = bytes.subarray(i, i + 0x2000)
    const codes = new Array<number>(chunk.length)
    for (let k = 0; k < chunk.length; k++) {
      const b = chunk[k]
      codes[k] = b >= 0x80 && b <= 0x9f ? HIGH.charCodeAt(b - 0x80) : b
    }
    out += String.fromCharCode(...codes)
  }
  return out
}
