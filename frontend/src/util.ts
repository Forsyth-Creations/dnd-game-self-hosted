export function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )
}

/** A modifier with its sign, e.g. `+2` or `-1`. */
export function signed(n: number): string {
  return n < 0 ? String(n) : `+${n}`
}
export function abilityMod(score: number): number {
  return Math.floor((score - 10) / 2)
}
