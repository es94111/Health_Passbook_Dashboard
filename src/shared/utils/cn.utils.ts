import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// tailwind-merge's default still follows Tailwind v3, where a font size drops an
// earlier `leading-*`. Tailwind v4 keeps it, so `leading-none` + `text-base` must
// survive the merge (card titles rely on it). Upstream makes this the default in
// its next major; drop the override then.
const twMerge = extendTailwindMerge({
  override: { conflictingClassGroups: { "font-size": [] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
