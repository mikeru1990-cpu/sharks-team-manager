import type { ScheduledMatch } from "./scheduledMatch"

export function recentSelections(raw: string | null, match: ScheduledMatch) {
  const history = JSON.parse(raw ?? "[]")
  if (!Array.isArray(history)) throw new Error("Invalid history")
  const seen = new Set<string>()
  return history.filter(r => r?.teamId === match.teamId && typeof r.eventId === "string" &&
    r.eventId !== match.id && Date.parse(r.startsAt) < Date.parse(match.startsAt) && Array.isArray(r.selected))
    .sort((a,b) => Date.parse(b.startsAt) - Date.parse(a.startsAt) || Date.parse(b.date) - Date.parse(a.date))
    .filter(r => !seen.has(r.eventId) && !!seen.add(r.eventId)).slice(0,3)
    .map(r => ({selected: r.selected as string[], seconds: (r.minutes ?? {}) as Record<string,number>,
      responses: (r.selectionResponses ?? {}) as Record<string,string>}))
}

export function selectionHint(rows: ReturnType<typeof recentSelections>, id: string) {
  if (!rows.length) return ""
  const selected = rows.filter(r => r.selected.includes(id))
  const seconds = selected.reduce((sum,r) => sum + (Number.isFinite(r.seconds[id]) ? Math.max(0,r.seconds[id]) : 0),0)
  const last = rows[0]
  const outcome = last.selected.includes(id) ? "Selected" : last.responses[id] === "available"
    ? "Available, not selected" : last.responses[id] === "unavailable" ? "Unavailable" : "No selection or confirmed availability recorded"
  return "Last match: " + outcome + (selected.length ? " · " + Math.floor(seconds/60) + " min logged across " + selected.length + " selection" + (selected.length === 1 ? "" : "s") : "")
}
