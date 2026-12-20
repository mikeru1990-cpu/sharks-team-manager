"use client"

import { useEffect, useMemo, useState, type CSSProperties } from "react"
import { recentSelections, selectionHint } from "../../lib/selectionHistory"
import { readQuarterDraft } from "../../lib/quarterPlanner"
import QuarterPlanner from "./RatedQuarterPlanner"
import { lineupProblem } from "../../lib/matchLineup"
import { matchWorkflowKey, responseForMatch, type ScheduledMatch } from "../../lib/scheduledMatch"
import TeamScopeBanner from "../layout/TeamScopeBanner"
import { isMatchdayEligible, type SquadStorePlayer } from "../../lib/squadStore"
import { useSquadPlayers } from "../../lib/useSquadPlayers"
import {
  getTeamFormat,
  loadTeamFormat,
  saveTeamFormat,
  teamFormats,
  type PitchSlot,
  type TeamFormatId,
} from "../../lib/teamFormat"

const tabs = ["Setup", "Squad", "Lineup", "Planner", "Live", "Report"] as const
const standaloneKey = "football-os-matchday-workflow-v6"
const historyKey = "football-os-match-history-v1"

type Tab = (typeof tabs)[number]
type EventType = "goal" | "sub" | "opp-goal" | "period"
type TimelineEvent = {
  id: number
  minute: number
  type: EventType
  label: string
  scorerId?: string
  offId?: string
  plannedCueId?: string
  onId?: string
}
type Minutes = Record<string, number>
type Positions = Record<string, string>
type Snapshot = {
  formation: string
  quarterDraft?: string | null
  home: number
  away: number
  live: string[]
  positions: Positions
  timeline: TimelineEvent[]
}

function spread(count: number) {
  if (count <= 1) return [50]
  const edge = count >= 4 ? 14 : count === 3 ? 20 : 31
  const width = 100 - edge * 2
  return Array.from({ length: count }, (_, index) => edge + (width * index) / (count - 1))
}

function formationLayout(formation: string): PitchSlot[] {
  const lines = formation
    .split("-")
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0)

  const total = lines.length
  const yPositions =
    total === 4 ? [72, 55, 37, 18] : total === 3 ? [68, 45, 19] : total === 2 ? [64, 24] : [45]

  const slots: PitchSlot[] = [{ key: "GK", label: "GK", x: 50, y: 89 }]

  lines.forEach((count, lineIndex) => {
    const xs = spread(count)
    const prefix = lineIndex === 0 ? "D" : lineIndex === total - 1 ? "F" : total === 4 && lineIndex === 1 ? "DM" : total === 4 && lineIndex === 2 ? "AM" : "M"
    xs.forEach((x, playerIndex) => {
      slots.push({
        key: `${prefix}${playerIndex + 1}`,
        label: count === 1 ? prefix : `${prefix}${playerIndex + 1}`,
        x,
        y: yPositions[lineIndex] ?? 45,
      })
    })
  })

  return slots
}

function firstName(players: SquadStorePlayer[], id: string) {
  const player = players.find((item) => item.id === id)
  return player?.knownAs ?? player?.name.split(" ")[0] ?? "Player"
}

function playerName(players: SquadStorePlayer[], id: string) {
  return players.find((item) => item.id === id)?.name ?? "Player"
}

function cuePlayerId(players: SquadStorePlayer[], label: string) {
  const norm = (s: string) => s.trim().toLowerCase().replace(/[-\s]+/g, " ")
  const matches = players.filter(p => [p.name, p.knownAs || "", p.name.split(/\s+/).slice(0,-1).join(" "), p.name.split(/\s+/)[0]].some(n => n && norm(n) === norm(label)))
  return matches.length === 1 ? matches[0].id : undefined
}

function plannedTiming(item: TimelineEvent) {
  if (item.type !== "sub" || !item.plannedCueId) return ""
  try {
    const cue: unknown = JSON.parse(item.plannedCueId)
    if (!Array.isArray(cue) || cue.length !== 4 || typeof cue[1] !== "number" || !Number.isInteger(cue[1]) || cue[1] < 0) return ""
    const delta = item.minute - cue[1]
    return `Planned ${cue[1]}′ · ${delta === 0 ? "on time" : Math.abs(delta) + " min " + (delta > 0 ? "later" : "earlier")}`
  } catch { return "" }
}

function periodClock(seconds: number, start: number | null, totalMinutes: number, periods: number) {
  if (start === null || totalMinutes === 0) return null
  const remaining = totalMinutes * 60 / periods - Math.max(0, seconds - start)
  const value = Math.abs(remaining)
  const display = Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0")
  return remaining > 0 ? display + " left" : remaining === 0 ? "Time reached" : display + " over"
}

function TouchlineNotes({ notes, minute, focusQuarter, fixtureKey, timeline, resolveSub }: { focusQuarter?: number; notes: string; minute?: number; fixtureKey: string; timeline: TimelineEvent[]; resolveSub: (off: string, on: string, plannedCueId: string) => (() => void) | undefined }) {
  const quarters = notes.split(/\r?\n/).map(line => line.trim().match(/^Q([1-4]):\s*(.+)$/i)).filter((row): row is RegExpMatchArray => row !== null)
  const [choice, choose] = useState(String(focusQuarter ?? ""))
  const current = quarters.find(row => row[1] === choice) ?? (focusQuarter ? undefined : quarters[0])
  const lines = current?.[2].split(/\s+\/\s+/)
  const changes: { at: number; on: string; off: string; quarter: string }[] = []
  for (const row of quarters) {
    for (const unit of row[2].split(/\s+\/\s+/)) {
      let previous: { end: number; name: string } | undefined
      for (const part of unit.split(",")) {
        const slot = part.trim().match(/^(?:plus\s+)?([^(),/\d]+?)\s+\((\d+)\s*[-–]\s*(\d+)\)(?:\s+in turn)?\.?$/)
        if (!slot || +slot[3] <= +slot[2]) { previous = undefined; continue }
        const name = slot[1].trim()
        if (previous && previous.end === +slot[2]) changes.push({ at: +slot[2], off: previous.name, on: name, quarter: row[1] })
        previous = { end: +slot[3], name }
      }
    }
  }
  const storageKey = fixtureKey + ":dismissed-cues"
  const [dismissed, setDismissed] = useState<string[]>([])
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) || "[]")
      if (Array.isArray(saved)) setDismissed(saved.filter((id): id is string => typeof id === "string"))
    } catch { /* The reminders still work without storage. */ }
  }, [storageKey])
  function cueId(change: typeof changes[number]) {
    return JSON.stringify([change.quarter, change.at, change.off, change.on])
  }
  function saveCues(ids: string[]) {
    setDismissed(ids)
    try { sessionStorage.setItem(storageKey, JSON.stringify(ids)) } catch { /* Keep in memory. */ }
  }
  const next = minute === undefined ? undefined : changes.sort((a,b) => a.at-b.at).find(change => !dismissed.includes(cueId(change)) && !timeline.some(item => item.plannedCueId === cueId(change)))
  const record = next && minute !== undefined && minute >= next.at ? resolveSub(next.off, next.on, cueId(next)) : undefined
  return <section style={panel}>
    {next && <p role="status"><strong>{minute !== undefined && next.at < minute ? "Still pending" : next.at === minute ? "Due now" : "Next planned sub"} · {next.at}′ (Q{next.quarter})</strong><br />{next.on} on for {next.off}</p>}
    {next && record && <button type="button" style={action} onClick={record}>Record sub: {next.on} on for {next.off}</button>}
    {next && minute !== undefined && minute >= next.at && !record && <p style={hint}>Check the players on the pitch and bench before recording this change manually.</p>}
    {next && minute !== undefined && minute >= next.at && <button type="button" style={action} onClick={() => saveCues([...dismissed, cueId(next)])}>Dismiss reminder</button>}
    {minute !== undefined && dismissed.length > 0 && <button type="button" style={tab} onClick={() => saveCues(dismissed.slice(0,-1))}>Undo last dismissal</button>}
    {!current && focusQuarter && <p>No Q{focusQuarter} lineup in the fixture notes.</p>}
    {current && <div>
      <strong>Quarter lineup</strong>
      <div style={{display:"flex", flexWrap:"wrap", gap:6, margin:"8px 0"}}>{Array.from(new Set(quarters.map(row => row[1]))).sort().map(q =>
        <button key={q} type="button" aria-pressed={q === current[1]} style={{...(q === current[1] ? tabOn : tab), minHeight:44}} onClick={() => choose(q)}>Q{q}</button>
      )}</div>
      {lines?.length === 3 ? lines.map((line, i) => <p key={i}><b>{["Defence","Midfield","Forward"][i]}:</b> {line}</p>) : <p>{current[2]}</p>}
    </div>}
    <details><summary style={{cursor:"pointer", padding:"10px 0", fontWeight:700}}>Touchline notes</summary>
      <p style={{whiteSpace:"pre-wrap", overflowWrap:"anywhere"}}>{notes}</p>
    </details>
  </section>
}

export default function MatchCentreWorkflow({ scheduledMatch }: { scheduledMatch?: ScheduledMatch }) {
  const key = scheduledMatch ? matchWorkflowKey(scheduledMatch) : standaloneKey
  const squadPlayers = useSquadPlayers()
  const players = useMemo(() => squadPlayers.filter(isMatchdayEligible), [squadPlayers])
  const [active, setActive] = useState<Tab>("Setup")
  const recent = useMemo(() => {
    if (!scheduledMatch || active !== "Squad" || typeof window === "undefined") return []
    try { return recentSelections(localStorage.getItem(historyKey), scheduledMatch) } catch { return [] }
  }, [scheduledMatch, active])
  const [format, setFormat] = useState<TeamFormatId>("7v7")
  const [selected, setSelected] = useState<string[]>(scheduledMatch ? [] : players.map((player) => player.id))
  const [starters, setStarters] = useState<string[]>(scheduledMatch ? [] : players.slice(0, 7).map((player) => player.id))
  const [live, setLive] = useState<string[]>([])
  const [formation, setFormation] = useState<string>(teamFormats["7v7"].defaultFormation)
  const [positions, setPositions] = useState<Positions>({})
  const [minutes, setMinutes] = useState<Minutes>({})
  const [timeline, setTimeline] = useState<TimelineEvent[]>([])
  const [undo, setUndo] = useState<Snapshot | null>(null)
  const [seconds, setSeconds] = useState(0)
  const [running, setRunning] = useState(false)
  const [periods, setPeriods] = useState<2 | 4>(4)
  const [matchMinutes, setMatchMinutes] = useState(60)
  const [periodStart, setPeriodStart] = useState<number | null>(0)
  const [atBreak, setAtBreak] = useState(false)
  const [period, setPeriod] = useState(0)
  const [home, setHome] = useState(0)
  const [away, setAway] = useState(0)
  const [finished, setFinished] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [restoredMatch, setRestoredMatch] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [saveRetry, setSaveRetry] = useState(0)

  const config = getTeamFormat(format)
  const required = config.playersOnPitch
  const layout = useMemo(() => formationLayout(formation), [formation])
  const minute = Math.floor(seconds / 60)
  const clock = useMemo(
    () => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`,
    [seconds],
  )
  const bench = selected.filter((id) => !live.includes(id))
  const least = bench.slice().sort((a, b) => (minutes[a] ?? 0) - (minutes[b] ?? 0))[0]
  const most = live
    .filter((id) => positions[id] !== "GK")
    .slice()
    .sort((a, b) => (minutes[b] ?? 0) - (minutes[a] ?? 0))[0]
  const matchUnderway = period > 0 && !finished
  const lineupReady = starters.length === required
  const selectionLocked = !loaded || period > 0 || finished
  const startingBench = selected.filter(id => !starters.includes(id))
  const startingProblem = lineupProblem(starters, selected, players.map(player => player.id), positions, layout.map(slot => slot.key))
  const canKickoff = !selectionLocked && startingProblem === null

  useEffect(() => {
    try {
      const raw = localStorage.getItem(key)
      const saved = raw ? JSON.parse(raw) : null
      const savedFormat: TeamFormatId = saved?.format && saved.format in teamFormats ? saved.format : loadTeamFormat()
      const savedConfig = getTeamFormat(savedFormat)

      setPeriods(saved?.periods === 4 ? 4 : saved ? 2 : savedFormat === "7v7" ? 4 : 2)
      setFormat(savedFormat)
      const defaultSelection = scheduledMatch ? [] : players.map((player) => player.id)
      setSelected(saved?.selected ?? defaultSelection)

      const savedSelected: string[] = saved?.selected ?? defaultSelection
      const validStarters: string[] = (saved?.starters ?? []).filter((id: string) => savedSelected.includes(id))
      const fitted = [...validStarters]
      for (const id of savedSelected) {
        if (fitted.length >= savedConfig.playersOnPitch) break
        if (!fitted.includes(id)) fitted.push(id)
      }
      setStarters(fitted.slice(0, savedConfig.playersOnPitch))

      const savedFormation = typeof saved?.formation === "string" && savedConfig.formations.includes(saved.formation)
        ? saved.formation
        : savedConfig.defaultFormation
      setFormation(savedFormation)
      setLive(saved?.live ?? [])
      setPositions(saved?.positions ?? {})
      setMinutes(saved?.minutes ?? {})
      setTimeline(saved?.timeline ?? [])
      setSeconds(saved?.seconds ?? 0)
      setMatchMinutes([0, 40, 50, 60, 70, 80, 90].includes(saved?.matchMinutes) ? saved.matchMinutes : saved?.period > 0 ? 0 : 60)
      setPeriodStart(Number.isInteger(saved?.periodStart) && saved.periodStart >= 0 && saved.periodStart <= saved.seconds ? saved.periodStart : (saved?.period ?? 0) <= 1 ? 0 : null)
      const legacyBreak = saved && saved.periods === undefined && saved.period === 2 && !saved.finished && Array.isArray(saved.timeline) && saved.timeline.find((entry: TimelineEvent) => entry?.label === 'Half time' || entry?.label === 'Second half started')?.label === 'Half time'
      setPeriod(legacyBreak ? 1 : saved?.period ?? 0)
      setAtBreak(Boolean(legacyBreak || saved?.atBreak))
      setHome(saved?.home ?? 0)
      setAway(saved?.away ?? 0)
      setFinished(saved?.finished ?? false)
      if (saved?.finished) {
        setActive("Report")
      } else if (typeof saved?.period === "number" && saved.period > 0) {
        setActive("Live")
        setRestoredMatch(true)
      }
    } catch {
      const fallback = getTeamFormat("7v7")
      setFormat("7v7")
      setFormation(fallback.defaultFormation)
      setSelected(scheduledMatch ? [] : players.map((player) => player.id))
      setStarters(scheduledMatch ? [] : players.slice(0, fallback.playersOnPitch).map((player) => player.id))
    }
    setLoaded(true)
  }, [])

  useEffect(() => {
    if (!loaded) return
    try { localStorage.setItem(
      key,
      JSON.stringify({ format, selected, starters, live, formation, positions, minutes, timeline, seconds, period, periods, atBreak, matchMinutes, periodStart, home, away, finished }),
    ); setSaveError(false) }
    catch { setSaveError(true) }
  }, [loaded, format, selected, starters, live, formation, positions, minutes, timeline, seconds, period, periods, atBreak, matchMinutes, periodStart, home, away, finished, saveRetry])

  useEffect(() => {
    if (!loaded) return
    const valid = new Set(players.map((player) => player.id))
    setSelected((current) => current.filter((id) => valid.has(id)))
    setStarters((current) => current.filter((id) => valid.has(id)).slice(0, required))
    setLive((current) => current.filter((id) => valid.has(id)).slice(0, required))
  }, [loaded, players, required])

  useEffect(() => {
    if (!running || finished) return
    const timer = window.setInterval(() => {
      setSeconds((value) => value + 1)
      setMinutes((current) => {
        const next = { ...current }
        live.forEach((id) => {
          next[id] = (next[id] ?? 0) + 1
        })
        return next
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [running, finished, live])

  function snapshot(quarterDraft?: string | null) {
    setUndo({ formation, quarterDraft, home, away, live: [...live], positions: { ...positions }, timeline: [...timeline] })
  }

  function makeEvent(type: EventType, label: string, extra: Partial<TimelineEvent> = {}, forcedMinute = minute): TimelineEvent {
    return {
      id: Date.now(),
      minute: forcedMinute,
      type,
      label: `${forcedMinute}' ${label}`,
      ...extra,
    }
  }

  function event(type: EventType, label: string, extra: Partial<TimelineEvent> = {}) {
    const next = makeEvent(type, label, extra)
    setTimeline((current) => [next, ...current])
  }

  function handleFormatChange(nextFormat: TeamFormatId) {
    if (selectionLocked) return
    const nextConfig = getTeamFormat(nextFormat)
    const fitted = starters.filter((id) => selected.includes(id))
    for (const id of selected) {
      if (fitted.length >= nextConfig.playersOnPitch) break
      if (!fitted.includes(id)) fitted.push(id)
    }

    setPeriods(nextFormat === "7v7" ? 4 : 2)
    setFormat(nextFormat)
    saveTeamFormat(nextFormat)
    setFormation(nextConfig.defaultFormation)
    setStarters(fitted.slice(0, nextConfig.playersOnPitch))
    setLive([])
    setPositions({})
  }

  function toggleSelected(id: string) {
    if (selectionLocked) return
    const removing = selected.includes(id)
    setSelected((current) => (removing ? current.filter((item) => item !== id) : [...current, id]))
    if (removing) setStarters((current) => current.filter((item) => item !== id))
  }

  function selectConfirmedPlayers() {
    if (!scheduledMatch || !loaded || period > 0 || finished) return
    if (!window.confirm("Replace this match's squad with players marked Available? Starters no longer selected will be removed. Review your match squad limit afterwards.")) return
    const confirmed = players.filter(player => responseForMatch(scheduledMatch, player) === "available").map(player => player.id)
    setSelected(confirmed)
    setStarters(current => current.filter(id => confirmed.includes(id)))
    setPositions(current => Object.fromEntries(Object.entries(current).filter(([id]) => confirmed.includes(id))))
  }

  function toggleStarter(id: string) {
    if (selectionLocked || !selected.includes(id)) return
    setStarters((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : current.length >= required
          ? current
          : [...current, id],
    )
  }

  function assign(ids: string[], nextFormation = formation) {
    const slots = formationLayout(nextFormation)
    const next: Positions = {}
    slots.forEach((slot, index) => {
      if (ids[index]) next[ids[index]] = slot.key
    })
    setPositions(next)
  }

  function swap(a: string, b: string) {
    snapshot()
    setPositions((current) => ({ ...current, [a]: current[b], [b]: current[a] }))
  }

  function kickoff() {
    if (!canKickoff) return
    const kickoffEvent = makeEvent("period", `Kick off · ${format} · ${formation}`, {}, 0)
    setLive([...starters])
    setPositions(Object.fromEntries(starters.map(id => [id, positions[id]])))
    setPeriod(1)
    setFinished(false)
    setHome(0)
    setAway(0)
    setSeconds(0)
    setPeriodStart(0)
    setMinutes({})
    setTimeline([kickoffEvent])
    setUndo(null)
    setActive("Live")
    setRunning(true)
  }

  function sub(offId: string, onId: string, plannedCueId?: string) {
    if (!matchUnderway || !live.includes(offId) || !bench.includes(onId)) return
    snapshot()
    const pos = positions[offId]
    setLive((current) => current.map((id) => (id === offId ? onId : id)))
    setPositions((current) => {
      const next = { ...current }
      delete next[offId]
      if (pos) next[onId] = pos
      return next
    })
    event("sub", `${playerName(players, offId)} → ${playerName(players, onId)}`, { offId, onId, plannedCueId })
  }

  function goal(scorerId: string) {
    snapshot()
    setHome((value) => value + 1)
    event("goal", `GOAL · ${playerName(players, scorerId)}`, { scorerId })
  }

  function oppGoal() {
    snapshot()
    setAway((value) => value + 1)
    event("opp-goal", "Opposition goal")
  }

  function undoLast() {
    if (!undo || finished) return
    if (running) {
      window.alert('Pause the match before undoing an action.')
      return
    }
    if (undo.quarterDraft !== undefined) {
      try {
        const draftKey = `${key}:quarters-v1`
        if (undo.quarterDraft === null) localStorage.removeItem(draftKey)
        else localStorage.setItem(draftKey, undo.quarterDraft)
      } catch {
        window.alert('The quarter plan could not be restored on this device. No changes were undone. Please try again.')
        return
      }
    }
    setFormation(undo.formation)
    setHome(undo.home)
    setAway(undo.away)
    setLive(undo.live)
    setPositions(undo.positions)
    setTimeline(undo.timeline)
    setUndo(null)
  }

  function endPeriod() {
    if (finished || atBreak || period < 1 || period >= periods) return
    setUndo(null)
    setRunning(false)
    setAtBreak(true)
    event("period", periods === 4 ? `End Q${period}` : "Half time")
  }

  function startNextPeriod() {
    if (finished || !atBreak || period < 1 || period >= periods) return
    setUndo(null)
    setPeriodStart(seconds)
    const nextPeriod = period + 1
    setPeriod(nextPeriod)
    setAtBreak(false)
    setRunning(true)
    event("period", periods === 4 ? `Q${nextPeriod} started` : "Second half started")
  }

  function fullTime() {
    if (finished || period === 0) return
    if (!window.confirm(`Finish this match at ${home}-${away}? Check the score first. This stops the clock and opens the report.`)) return
    setRunning(false)
    const fullTimeEvent = makeEvent("period", `FULL TIME · ${home}-${away}`)
    const finalTimeline = [fullTimeEvent, ...timeline]
    try {
      const old = JSON.parse(localStorage.getItem(historyKey) ?? "[]")
      if (!Array.isArray(old)) throw new Error('Invalid saved history')
      localStorage.setItem(
        historyKey,
        JSON.stringify(
          [
            {
              id: Date.now(),
              ...(scheduledMatch ? { eventId: scheduledMatch.id, teamId: scheduledMatch.teamId, title: scheduledMatch.title, startsAt: scheduledMatch.startsAt, selectionResponses: Object.fromEntries(players.map(p => [p.id, responseForMatch(scheduledMatch, p)])) } : {}),
              date: new Date().toISOString(),
              format,
              home,
              away,
              seconds,
              formation,
              selected,
              starters,
              minutes,
              timeline: finalTimeline,
            },
            ...old,
          ].slice(0, 100),
        ),
      )
    } catch {
      window.alert('The match history could not be saved on this device. The match is paused, not finished. Keep this page open and try Full time again.')
      return
    }
    setUndo(null)
    setFinished(true)
    setAtBreak(false)
    setTimeline(finalTimeline)
    setActive("Report")
  }

  function changeFormation(nextFormation: string) {
    if (!config.formations.includes(nextFormation)) return
    snapshot()
    setFormation(nextFormation)
    assign(live.length === required ? live : starters, nextFormation)
  }

  return (
    <div style={{ display: "grid", gap: 14, paddingBottom: 150, color: "white" }}>
      <TeamScopeBanner
        section="Match Centre"
        detail="One match workflow powered by the shared 5v5, 7v7, 9v9 and 11v11 team-format engine."
      />
      {saveError && <section role="alert" style={{ padding: 16, border: '2px solid #fbbf24', borderRadius: 12, background: '#422006' }}>
        <strong>Match changes are not saved on this device.</strong>
        <p>Keep this page open. Closing or reloading could lose recent changes.</p>
        <button style={action} onClick={() => setSaveRetry(value => value + 1)}>Retry saving</button>
      </section>}
      {restoredMatch && !finished && <section role="status" style={panel}>
        <strong>Your match has been restored.</strong>
        <p>The saved score, lineup and playing time were loaded from this device with the clock paused. Time away from the app was not added. Check the clock before resuming.</p>
        <button type="button" style={action} onClick={() => setRestoredMatch(false)}>Got it</button>
      </section>}

      {!(active === "Live" && matchUnderway) && <section style={hero}>
        <div>
          <small>{finished ? "FULL TIME" : atBreak ? (periods === 4 ? `BREAK AFTER Q${period}` : "HALF TIME") : periods === 4 && period ? `QUARTER ${period} OF 4` : period === 2 ? "SECOND HALF" : period === 1 ? "FIRST HALF" : "PRE-MATCH"}</small>
          <h2 style={{ margin: "4px 0" }}>{running ? "LIVE" : finished ? "COMPLETE" : period > 0 ? "PAUSED" : "READY"}</h2>
          <b>{clock}</b>
        </div>
        <div style={{ textAlign: "right" }}>
          <strong style={{ fontSize: 34 }}>{home}-{away}</strong>
          <small style={{ display: "block" }}>LEONARD STANLEY · {format}</small>
        </div>
      </section>}

      <div style={tabsStyle}>
        {tabs.map((tabName) => (
          <button key={tabName} onClick={() => setActive(tabName)} style={active === tabName ? tabOn : tab}>
            {tabName === "Planner" ? "Rotations" : tabName}
          </button>
        ))}
      </div>

      {active === "Live" && matchUnderway && (
        <Live
          squadIds={selected}
          draftKey={key + ":quarters-v1"}
          elapsed={seconds}
          periodStart={periodStart}
          matchMinutes={matchMinutes}
          reviewPlan={()=>setActive("Planner")}
          clock={clock}
          lastAction={timeline[0]}
          remaining={periodClock(seconds, periodStart, matchMinutes, periods)}
          running={running}
          setRunning={setRunning}
          home={home}
          away={away}
          live={live}
          bench={bench}
          sub={sub}
          goal={goal}
          oppGoal={oppGoal}
          positions={positions}
          minutes={minutes}
          formation={formation}
          formations={config.formations}
          format={format}
          expected={required}
          layout={layout}
          changeFormation={changeFormation}
          swap={swap}
          undoLast={undoLast}
          canUndo={!!undo && !running && !finished}
          least={least}
          most={most}
          period={period}
          atBreak={atBreak} periods={periods} endPeriod={endPeriod}
          startNextPeriod={startNextPeriod}
          fullTime={fullTime}
        />
      )}

      {active === "Live" && matchUnderway && matchMinutes > 0 && (
        <section style={panel}>
          <strong>Half-game check · {matchMinutes / 2} min each</strong>
          {selected.every(id=>(minutes[id] ?? 0)>=matchMinutes*30) ? <span>Everyone has reached half a game.</span> :
            selected.filter(id=>(minutes[id] ?? 0)<matchMinutes*30).sort((a,b)=>(minutes[a]??0)-(minutes[b]??0)).map(id=>{
              const need = matchMinutes*30 - (minutes[id] ?? 0)
              const urgent = need >= matchMinutes*60 - seconds
              return <span key={id} style={{color:urgent?'#fcd34d':'#e2e8f0'}}>{playerName(players,id)} · {live.includes(id)?'Playing':'Sub'} · {Math.ceil(need/60)} min needed{urgent?' · Check now':''}</span>
            })}
        </section>
      )}
      {(active === "Live" || active === "Lineup") && !finished && <button type="button" style={action} onClick={() => setActive("Planner")}>{atBreak && periods === 4 ? `Review Q${period + 1} positions and bench` : "View position strengths and quarter rotations"}</button>}

      {active === "Planner" && (
        <QuarterPlanner
          matchState={{ atBreak, ours:home, theirs:away, played:minutes, live, seconds, period, periods }}
          matchMinutes={matchMinutes}
          key={key}
          storageKey={key}
          players={players.filter(player => selected.includes(player.id))}
          slots={layout.map(slot => slot.key)}
          layout={layout}
          locked={selectionLocked}
          running={running}
          finished={finished}
          onApply={(plan, quarter) => {
            if (running || finished) return false
            const ids = Object.values(plan.lineup)
            const nextPositions = Object.fromEntries(Object.entries(plan.lineup).map(([slot, id]) => [id, slot]))
            if (lineupProblem(ids, selected, players.map(player => player.id), nextPositions, layout.map(slot => slot.key))) return false
            if (period === 0) setStarters(ids)
            else {
              let quarterDraft: string | null
              try { quarterDraft = localStorage.getItem(`${key}:quarters-v1`) }
              catch {
                window.alert('Cannot read the saved quarter plan. No lineup changes were made. Please try again.')
                return false
              }
              snapshot(quarterDraft)
              setLive(ids)
              event("period", `Quarter ${quarter} lineup applied`)
            }
            setPositions(nextPositions)
            return true
          }}
        />
      )}

      {scheduledMatch?.notes.trim() && (active === "Planner" || active === "Live") && (
        <TouchlineNotes key={`${key}:${period}:${atBreak}`} focusQuarter={active === "Live" && periods === 4 && period ? period + Number(atBreak) : undefined} fixtureKey={key} timeline={timeline} resolveSub={(off, on, plannedCueId) => {
          if (!loaded || period < 1 || finished) return undefined
          const offId = cuePlayerId(players, off), onId = cuePlayerId(players, on)
          if (!offId || !onId || offId === onId || !live.includes(offId) || !bench.includes(onId)) return undefined
          return () => sub(offId, onId, plannedCueId)
        }} notes={scheduledMatch.notes} minute={active === "Live" && !finished ? Math.floor(seconds / 60) : undefined} />
      )}

      {active === "Setup" && (
        <section style={panel}>
          <div style={sectionHead}>
            <div>
              <small style={eyebrow}>MATCH FORMAT</small>
              <h2 style={{ margin: "3px 0 0" }}>Match setup</h2>
            </div>
            <strong>{required} on pitch</strong>
          </div>
          <FormatPicker value={format} change={handleFormatChange} disabled={selectionLocked} />
          <label style={{display:"block", marginBottom:12}}>Match length <select disabled={selectionLocked} value={matchMinutes} onChange={e => setMatchMinutes(Number(e.target.value))}>
            {[0, 40, 50, 60, 70, 80, 90].map(n => <option key={n} value={n}>{n ? n + " minutes" : "Clock only"}</option>)}
          </select></label>
          <label>Match periods <select disabled={selectionLocked} value={periods} onChange={e => setPeriods(e.target.value === "4" ? 4 : 2)}><option value={4}>4 quarters</option><option value={2}>2 halves</option></select></label>
          <div style={summaryStrip}>
            <span>{config.label}</span>
            <span>{formation}</span>
            <span>{starters.length}/{required} starters</span>
          </div>
          <FormationPicker formations={config.formations} value={formation} change={changeFormation} disabled={selectionLocked} />
          {startingProblem && !selectionLocked && <p role="status" style={hint}>{startingProblem} Open Lineup to prepare your team.</p>}
          <button style={primary} disabled={!canKickoff} onClick={kickoff}>
            {finished ? "Match completed" : matchUnderway ? "Match already in progress" : `Kick off ${format}`}
          </button>
        </section>
      )}

      {active === "Squad" && (
        <section style={panel}>
          <div style={sectionHead}>
            <h2 style={{ margin: 0 }}>Squad selection</h2>
            <strong>{selected.length} selected</strong>
          </div>
          {scheduledMatch && <div style={{ ...panel, marginBottom: 12 }}>
            <strong>Schedule responses</strong>
            <p style={hint}>{scheduledMatch.availabilityCapturedAt
              ? `Snapshot from Schedule · ${new Date(scheduledMatch.availabilityCapturedAt).toLocaleString("en-GB")}`
              : "No availability snapshot for this match yet."} Reopen this match from Schedule to bring across updated responses. Your saved lineup is kept.</p>
            <p style={hint}>These are event responses, not automatic selection. Players generally marked Injured or Unavailable in Team are excluded from this list.</p>
            <button type="button" style={action} disabled={!loaded || period > 0 || finished || !scheduledMatch.availabilityCapturedAt} onClick={selectConfirmedPlayers}>Use Available responses</button>
            {(period > 0 || finished) && <p style={hint}>Squad changes are locked after kick-off. Use Live for substitutions.</p>}
          </div>}
          {scheduledMatch && <p style={hint}>{recent.length ? "Selection history · last " + recent.length + " completed scheduled match" + (recent.length === 1 ? "" : "es") + " on this device." : "No previous scheduled match history available on this device."}</p>}
          {players.map((player) => (
            <button
              key={player.id}
              type="button"
              aria-pressed={selected.includes(player.id)}
              disabled={selectionLocked}
              onClick={() => toggleSelected(player.id)}
              style={{ ...row, background: selected.includes(player.id) ? "rgba(37,99,235,.2)" : "rgba(2,6,23,.48)" }}
            >
              {selected.includes(player.id) ? "✓ SELECTED" : "+ ADD"} · {player.knownAs ?? player.name}
              {scheduledMatch && <span style={{ display: "block", marginTop: 5, fontSize: 13 }}>
                {recent.length > 0 && <span style={{display:"block"}}>{selectionHint(recent, player.id)}</span>}
                Response: {{ available: "Available", maybe: "Maybe", unavailable: "Unavailable", unanswered: "Awaiting response" }[responseForMatch(scheduledMatch, player)]}
              </span>}
            </button>
          ))}
        </section>
      )}

      {active === "Lineup" && (
        <section style={panel}>
          <div style={sectionHead}>
            <div>
              <small style={eyebrow}>{format} · {formation}</small>
              <h2 style={{ margin: "3px 0 0" }}>Starting lineup</h2>
            </div>
            <strong>{starters.length}/{required}</strong>
          </div>
          <FormationPicker formations={config.formations} value={formation} change={changeFormation} disabled={selectionLocked} />
          <p style={hint}>Choose the starters, apply the formation, then tap two players on the pitch to swap their roles.</p>
          <div style={summaryStrip}>
            <span>{starters.length}/{required} starting</span>
            <span>{startingBench.length} on bench</span>
            <span>{selected.length} attending</span>
          </div>
          {selectionLocked && <p style={hint}>Starting selection is locked. Use Live to manage the team on the pitch.</p>}
          {players.filter((player) => selected.includes(player.id)).map((player) => (
            <button
              key={player.id}
              type="button"
              disabled={selectionLocked}
              aria-pressed={starters.includes(player.id)}
              onClick={() => toggleStarter(player.id)}
              style={{ ...row, background: starters.includes(player.id) ? "rgba(16,185,129,.22)" : "rgba(2,6,23,.48)" }}
            >
              {starters.includes(player.id) ? "STARTING" : "BENCH"} · {player.knownAs ?? player.name}
              <span style={{ display: "block", marginTop: 5, fontSize: 13, color: "#cbd5e1" }}>
                Preferred: {player.primaryPosition}{player.secondaryPositions.length ? ` · Also: ${player.secondaryPositions.join(", ")}` : ""}
              </span>
            </button>
          ))}
          {lineupReady && (
            <>
              <button style={action} disabled={selectionLocked} onClick={() => assign(starters)}>Apply {formation}</button>
              {!selectionLocked && <Pitch ids={starters} positions={positions} minutes={minutes} swap={swap} layout={layout} expected={required} />}
            </>
          )}
          <div style={{ ...panel, marginTop: 12 }}>
            <strong>Starting bench · {startingBench.length}</strong>
            <p style={hint}>{startingBench.length ? startingBench.map(id => playerName(players, id)).join(" · ") : "No substitutes selected."}</p>
          </div>
          {!selectionLocked && <p role="status" style={hint}>{startingProblem ?? "Positions checked. Kick-off will keep this exact lineup."}</p>}
          <button style={primary} disabled={!canKickoff} onClick={kickoff}>
            {finished ? "Match completed" : matchUnderway ? "Match in progress" : "Use this lineup & kick off"}
          </button>
        </section>
      )}

      {active === "Live" && !matchUnderway && (
        <section style={panel}><strong>{finished ? "Match finished" : "Ready for kick-off?"}</strong>
          <button style={primary} onClick={() => setActive(finished ? "Report" : "Lineup")}>{finished ? "View match report" : "Review starting lineup"}</button>
        </section>
      )}
      {active === "Report" && (
        <section style={panel}>
          <div style={sectionHead}>
            <div>
              <small style={eyebrow}>{format} · {formation}</small>
              <h2 style={{ margin: "3px 0 0" }}>{finished ? "Full-time report" : "Match report"}</h2>
            </div>
            <strong style={{ fontSize: 30 }}>{home}-{away}</strong>
          </div>
          <p style={hint}>{clock} · {timeline.filter((item) => item.type === "goal").length} goals recorded</p>
          {selected
            .slice()
            .sort((a, b) => (minutes[b] ?? 0) - (minutes[a] ?? 0))
            .map((id) => (
              <div key={id} style={playerRow}>
                <strong>{playerName(players, id)}</strong>
                <em>{Math.floor((minutes[id] ?? 0) / 60)} min</em>
              </div>
            ))}
          <h3>Timeline</h3>
          {timeline.map(item => {
            const timing = plannedTiming(item)
            return <div key={item.id} style={eventStyle}>{item.label}{timing && <small style={{display:"block", marginTop:4}}>{timing}</small>}</div>
          })}
        </section>
      )}
    </div>
  )
}

function FormatPicker({ value, change, disabled }: { value: TeamFormatId; change: (format: TeamFormatId) => void; disabled?: boolean }) {
  return (
    <div style={four}>
      {(Object.keys(teamFormats) as TeamFormatId[]).map((format) => (
        <button key={format} disabled={disabled} onClick={() => change(format)} style={value === format ? primary : action}>
          {format}
        </button>
      ))}
    </div>
  )
}

function FormationPicker({ formations, value, change, disabled }: { formations: string[]; value: string; change: (formation: string) => void; disabled?: boolean }) {
  return (
    <div style={formationGrid}>
      {formations.map((formation) => (
        <button key={formation} disabled={disabled} onClick={() => change(formation)} style={value === formation ? primary : action}>
          {formation}
        </button>
      ))}
    </div>
  )
}

function Pitch({
  ids,
  positions,
  minutes,
  swap,
  layout,
  expected,
}: {
  ids: string[]
  positions: Positions
  minutes: Minutes
  swap: (a: string, b: string) => void
  layout: PitchSlot[]
  expected: number
}) {
  const players = useSquadPlayers()
  const [picked, setPicked] = useState("")
  const spots = Object.fromEntries(layout.map((slot) => [slot.key, slot])) as Record<string, PitchSlot>

  return (
    <div>
      <div style={pitchHelp}>
        {picked ? `Selected ${playerName(players, picked)}. Tap another player to swap.` : "Tap a player, then another player to swap positions."}
      </div>
      <div style={pitch}>
        <i style={halfwayLine} />
        <i style={centreCircle} />
        <i style={topBox} />
        <i style={bottomBox} />
        {ids.map((id, index) => {
          const fallback = { x: 28 + (index % 3) * 22, y: 25 + Math.floor(index / 3) * 24, key: "", label: "SET" }
          const spot = spots[positions[id]] ?? fallback
          return (
            <button
              type="button"
              aria-pressed={picked === id}
              key={id}
              onClick={() => {
                if (!picked) return setPicked(id)
                if (picked === id) return setPicked("")
                swap(picked, id)
                setPicked("")
              }}
              style={{
                ...token,
                left: `${spot.x}%`,
                top: `${spot.y}%`,
                background: picked === id ? "linear-gradient(145deg,#f59e0b,#d97706)" : "linear-gradient(145deg,#2563eb,#7c3aed)",
                outline: picked === id ? "3px solid rgba(253,230,138,.72)" : "none",
              }}
            >
              <small>{spot.label}</small>
              <strong>{firstName(players, id)}</strong>
              <span>{Math.floor((minutes[id] ?? 0) / 60)}m</span>
            </button>
          )
        })}
      </div>
      <div style={pitchFooter}>
        <span>{ids.length}/{expected} on pitch</span>
        <span>{ids.every((id) => positions[id]) ? "Shape ready" : "Apply formation"}</span>
        <span>Tap-to-swap</span>
      </div>
    </div>
  )
}

function pitchChanges(lineup: Record<string,string>, live: string[], positions: Positions, layout: PitchSlot[]) {
  function role(key:string) {
    const slot = layout.find(s=>s.key===key)
    if (!slot) return key || "Position unknown"
    const line = key.replace(/\d+$/, "")
    const label = ({GK:"Keeper",D:"Back",M:"Mid",DM:"Holding mid",AM:"Attacking mid",F:"Forward"} as Record<string,string>)[line] ?? key
    const peers = layout.filter(s=>s.key.replace(/\d+$/, "")===line)
    if (peers.length===1) return label
    if (peers.length>3) return label+" "+key.slice(line.length)
    return (slot.x<50 ? "Left " : slot.x>50 ? "Right " : "Centre ")+label.toLowerCase()
  }
  const next = Object.values(lineup)
  const off = live.filter(id=>!next.includes(id))
  const on = Object.entries(lineup).filter(([,id])=>!live.includes(id)).map(([slot,id])=>({id,to:role(slot)}))
  const moves = Object.entries(lineup).filter(([slot,id])=>live.includes(id) && positions[id]!==slot)
    .map(([slot,id])=>({id,from:role(positions[id]),to:role(slot)}))
  return {off,on,moves}
}

function RotationPitches({layout,live,positions,lineup,changes,quarter,name}:{
  layout:PitchSlot[]; live:string[]; positions:Positions; lineup:Record<string,string>
  changes:ReturnType<typeof pitchChanges>; quarter:number; name:(id:string)=>string
}) {
  const [selected,setSelected] = useState("")
  const focus = changes.moves.find(m=>m.id===selected) ?? changes.moves[0]
  const current = Object.fromEntries(live.map(id=>[positions[id],id]))
  const ids = Array.from(new Set([...live,...Object.values(lineup)]))
  const initials = ids.map(id=>{
    const parts = (name(id).trim() || "Player").split(/[\s-]+/)
    return (parts.length>1 ? parts[0][0]+parts[parts.length-1][0] : parts[0].slice(0,2)).toUpperCase()
  })
  function badge(id:string) {
    const i=ids.indexOf(id), code=initials[i]
    return initials.indexOf(code)===initials.lastIndexOf(code) ? code : code+(initials.slice(0,i+1).filter(x=>x===code).length)
  }
  const start = focus && layout.find(s=>current[s.key]===focus.id)
  const end = focus && layout.find(s=>lineup[s.key]===focus.id)
  function arrow(from:PitchSlot,to:PitchSlot) {
    const dx=(to.x-from.x)*2, dy=(to.y-from.y)*2.8
    const length=Math.hypot(dx,dy)
    const transform=`translate(${from.x*2} ${from.y*2.8}) rotate(${Math.atan2(dy,dx)*180/Math.PI})`
    if (length<48) return <g transform={transform}><path d={`M0 -18 Q${length/2} -32 ${length} -18 l-5 -10 m5 10 l-11 1`} stroke="#fde047" strokeWidth="3" fill="none"/></g>
    return <g transform={transform}>
      <path d={`M16 0 H${length-22}`} stroke="#091a32" strokeWidth="8"/>
      <path d={`M16 0 H${length-22}`} stroke="#fde047" strokeWidth="4"/>
      <path d={`M${length-15} 0 l-12 -8 v16 Z`} fill="#fde047" stroke="#091a32"/>
    </g>
  }
  function board(upcoming:boolean) {
    const side=upcoming?lineup:current
    const title=upcoming?"Q"+quarter+" · Next":"On pitch"
    return <div style={{minWidth:0}}>
      <div style={{fontWeight:800,textAlign:"center",paddingBottom:5,fontSize:14}}>{title}</div>
      <svg role="img" aria-label={title+": "+layout.map(s=>s.label+" "+(side[s.key]?name(side[s.key]):"empty")).join(", ")}
        viewBox="0 0 200 280" style={{width:"100%",display:"block",borderRadius:10,background:"#085445"}}>
        {[0,2,4,6].map(i=><rect key={i} y={i*35} width="200" height="35" fill="#ffffff" opacity=".05"/>)}
        <g stroke="#a7f3d0" opacity=".65" strokeWidth="1.5" fill="none">
          <rect x="6" y="6" width="188" height="268"/>
          <path d="M6 140H194 M49 6V40H151V6 M49 274V240H151V274 M77 6V19H123V6 M77 274V261H123V274"/>
          <circle cx="100" cy="140" r="24"/>
        </g>
        {!upcoming && start && end && arrow(start,end)}
        {layout.map(s=>{
          const id=side[s.key]
          if (!id) return null
          const off=changes.off.includes(id), on=changes.on.some(p=>p.id===id)
          const move=changes.moves.some(p=>p.id===id)
          const colour=off?"#fda4af":on?"#86efac":move?"#93c5fd":"#f8fafc"
          const active=focus?.id===id
          return <g key={s.key} transform={`translate(${s.x*2} ${s.y*2.8})`}>
            <title>{name(id)+" · "+s.label}</title>
            <circle r="15" fill={colour} stroke={active?"#fde047":"#092034"} strokeWidth={active?4:2}/>
            <text y="5" textAnchor="middle" fontSize={badge(id).length>2?11:15} fontWeight="900" fill="#08162b">{badge(id)}</text>
          </g>
        })}
      </svg>
    </div>
  }
  return <>
    <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:8}}>{board(false)}{board(true)}</div>
    {focus && <small style={{color:"#fde68a"}}>Arrow: {name(focus.id)} · Tap a move to follow it.</small>}
    {!!changes.off.length && <div><b style={{color:"#fda4af"}}>OFF</b> · {changes.off.map(id=>badge(id)+" "+name(id)).join(", ")}</div>}
    {changes.on.map(p=><div key={p.id}><b style={{color:"#86efac"}}>ON</b> · {badge(p.id)} {name(p.id)} → {p.to}</div>)}
    {changes.moves.map(p=><button key={p.id} type="button" aria-pressed={focus?.id===p.id} onClick={()=>setSelected(p.id)}
      style={{...row,fontSize:15,borderColor:focus?.id===p.id?"#fde047":"#476489"}}>
      <b style={{color:"#93c5fd"}}>MOVE</b> · {badge(p.id)} {name(p.id)} · {p.from} → {p.to}
    </button>)}
    <details><summary style={{padding:"12px 0",cursor:"pointer"}}>All positions</summary>
      {layout.map(s=><p key={s.key}><b>{s.label}</b> · {current[s.key]?name(current[s.key]):"—"} → {name(lineup[s.key])}</p>)}
    </details>
  </>
}

function Live({
  squadIds, draftKey, elapsed, periodStart, matchMinutes, reviewPlan,
  clock, remaining, lastAction,
  running,
  setRunning,
  home,
  away,
  live,
  bench,
  sub,
  goal,
  oppGoal,
  positions,
  minutes,
  formation,
  formations,
  format,
  expected,
  layout,
  changeFormation,
  swap,
  undoLast,
  canUndo,
  least,
  most,
  period,
  atBreak, periods, endPeriod, startNextPeriod,
  fullTime,
}: {
  squadIds:string[]
  draftKey:string
  elapsed:number
  periodStart:number | null
  matchMinutes:number
  reviewPlan:()=>void
  lastAction?: TimelineEvent
  remaining: string | null
  clock: string
  running: boolean
  setRunning: (value: boolean) => void
  home: number
  away: number
  live: string[]
  bench: string[]
  sub: (offId: string, onId: string) => void
  goal: (id: string) => void
  oppGoal: () => void
  positions: Positions
  minutes: Minutes
  formation: string
  formations: string[]
  format: TeamFormatId
  expected: number
  layout: PitchSlot[]
  changeFormation: (formation: string) => void
  swap: (a: string, b: string) => void
  undoLast: () => void
  canUndo: boolean
  least?: string
  most?: string
  period: number
  atBreak: boolean
  periods: 2 | 4
  endPeriod: () => void
  startNextPeriod: () => void
  fullTime: () => void
}) {
  const players = useSquadPlayers()
  const [off, setOff] = useState("")
  const [on, setOn] = useState("")
  const [scoring, setScoring] = useState<"team" | "opposition" | "sub" | null>(null)
  function choose(tool: typeof scoring) {
    setOff("")
    setOn("")
    setScoring(tool)
  }
  const stage = periods === 4 ? "Q" + period : "Half " + period
  const [rawDraft,setRawDraft] = useState<string|null>(null)
  const roster = useMemo(()=>players.filter(p=>squadIds.includes(p.id)),[players,squadIds])
  const signature = JSON.stringify([roster.map(p=>[p.id,p.primaryPosition,p.secondaryPositions]).sort(),layout.map(s=>s.key)])
  useEffect(()=>{
    try { setRawDraft(localStorage.getItem(draftKey)) }
    catch { setRawDraft(null) }
  },[draftKey,lastAction])
  const draft = useMemo(()=>readQuarterDraft(rawDraft,signature,roster,layout.map(s=>s.key)),[rawDraft,signature,roster,layout])
  const applied = draft?.applied ?? 0
  const next = draft?.plans[applied]
  const quarterSeconds = (matchMinutes ? matchMinutes/4 : draft?.duration ?? 0)*60
  const due = periods===4 && periodStart!==null
    ? quarterSeconds - (elapsed-periodStart) : applied*quarterSeconds-elapsed
  const ready = periods===4 && atBreak && applied===period
  const inSync = periods===4 ? applied===period : due > -quarterSeconds
  const changes = next && applied>0 && inSync ? pitchChanges(next.lineup,live,positions,layout) : null
  const displayName = (id:string) => {
    const name = firstName(roster,id)
    return roster.filter(p=>firstName(roster,p.id)===name).length>1 ? playerName(roster,id) : name
  }
  const tap = {...action,minHeight:56,fontSize:16,padding:"8px 4px"}
  const validOff = live.includes(off)
  const validOn = bench.includes(on)
  return (
    <section style={panel} aria-label="Live match controls">
      <div style={liveHead}>
        <div>
          <small style={eyebrow}>{stage} · {atBreak ? "BREAK" : running ? "PLAYING" : "PAUSED"}</small>
          <h2 style={{margin:"4px 0",fontSize:17}}>Us <span style={{fontSize:"clamp(28px,8vw,42px)",fontVariantNumeric:"tabular-nums"}}>{home}–{away}</span> Them</h2>
          <strong>{clock} played</strong>{!atBreak && remaining && <div>{stage} · {remaining}</div>}
        </div>
        <button style={{...primary,minHeight:62,minWidth:90,fontSize:17}} onClick={() => { if (atBreak) { choose(null); startNextPeriod() } else setRunning(!running) }}>{atBreak ? (periods === 4 ? `Start Q${period + 1}` : "Start second half") : running ? "Pause" : "Resume"}</button>
      </div>
      <div style={three}>
        <button style={tap} onClick={() => choose("team")}>Our goal</button>
        <button style={tap} onClick={() => choose("opposition")}>Their goal</button>
        <button style={tap} onClick={() => choose("sub")}>Subs</button>
      </div>
      <div role="status" aria-live="polite" style={hint}>{lastAction ? `Last recorded · ${lastAction.minute}′ · ${lastAction.label}` : "No match actions recorded yet."}</div>
      {scoring === "sub" && <div style={chooser}>
        <strong>{!bench.length ? "No substitutes on the bench" : !validOff ? "Who is coming off?" : !validOn ? "Who is going on?" : "Confirm substitution"}</strong>
        {bench.length > 0 && !validOff && live.map(id => <button key={id} style={tap} onClick={() => {setOff(id);setOn("")}}>{playerName(players,id)}</button>)}
        {validOff && <span>Off: {playerName(players,off)}</span>}
        {validOff && !validOn && bench.map(id => <button key={id} style={tap} onClick={() => setOn(id)}>{playerName(players,id)}</button>)}
        {validOff && validOn && <button style={primary} onClick={() => {sub(off,on);choose(null)}}>Confirm: {playerName(players,on)} on for {playerName(players,off)}</button>}
        <button style={tap} onClick={() => choose(null)}>Cancel</button>
      </div>}

      {scoring === "opposition" && <div style={chooser}><strong>Record a goal for the opposition?</strong><button style={primary} onClick={() => { oppGoal(); setScoring(null) }}>Confirm opposition goal</button><button style={tap} onClick={() => setScoring(null)}>Cancel</button></div>}
      {scoring === "team" && (
        <div style={chooser}>
          <strong>Who scored?</strong>
          {live.map((id) => (
            <button key={id} style={row} onClick={() => { goal(id); setScoring(null) }}>{playerName(players, id)}</button>
          ))}
          <button style={tap} onClick={() => setScoring(null)}>Cancel</button>
        </div>
      )}

      <div style={two}>
        {!atBreak && period < periods && <button style={tap} onClick={() => {choose(null);endPeriod()}}>{periods === 4 ? `End Q${period}` : "Half time"}</button>}
        <button disabled={!canUndo} style={tap} onClick={undoLast}>Undo last change</button>
      </div>
      {!scoring && <section aria-label="Pitch-side rotations" style={{display:"grid",gap:9,background:"#101f36",borderRadius:14,padding:14,overflowWrap:"anywhere"}}>
        {changes ? <>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:6}}>
            <strong>Q{applied+1} changes</strong>
            <b style={{color:ready || due<=60?"#fcd34d":"#93c5fd",fontSize:21,fontVariantNumeric:"tabular-nums"}}>
              {ready || due<=0 ? "Due now" : Math.floor(due/60)+":"+String(due%60).padStart(2,"0")+" left"}
            </b>
          </div>
          {next && <RotationPitches key={applied} layout={layout} live={live} positions={positions}
            lineup={next.lineup} changes={changes} quarter={applied+1} name={displayName}/>}
          {!changes.off.length && !changes.on.length && !changes.moves.length && <span>Same players and positions. Confirm the quarter in Rotations.</span>}
          <button style={{...tap,background:"#1d4ed8"}} onClick={reviewPlan}>Review Q{applied+1} in Rotations</button>
        </> : <span>{!applied ? "No active rotation plan. Use Subs for manual changes." : applied===4 ? "Q4 applied · Final rotation" : atBreak && applied===period+1 ? "Q"+applied+" ready to start" : "Check the clock and applied quarter in Rotations."}</span>}
      </section>}
      <details><summary style={{cursor:"pointer", padding:"14px 0"}}>Finish match</summary>
        <button style={danger} onClick={fullTime}>Full time</button>
      </details>
      <details><summary style={{cursor:"pointer", padding:"14px 0"}}>Pitch and formation</summary>
      <FormationPicker formations={formations} value={formation} change={changeFormation} />
      <Pitch ids={live} positions={positions} minutes={minutes} swap={swap} layout={layout} expected={expected} />
      </details>

      {!changes && least && most && (
        <div style={fair}>
          <small>FAIR MINUTES SUGGESTION</small>
          <strong>{playerName(players, least)} ON · {playerName(players, most)} OFF</strong>
          <span>{Math.floor((minutes[least] ?? 0) / 60)}m vs {Math.floor((minutes[most] ?? 0) / 60)}m</span>
        </div>
      )}

    </section>
  )
}

const hero: CSSProperties = {
  borderRadius: 22,
  padding: 16,
  background: "#0d1829",
  border: "1px solid #1f3048",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  boxShadow: "0 12px 35px rgba(0,0,0,.18)",
}
const panel: CSSProperties = {
  borderRadius: 22,
  padding: 14,
  background: "#0d1829",
  border: "1px solid #1f3048",
  display: "grid",
  gap: 9,
}
const sectionHead: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }
const eyebrow: CSSProperties = { color: "#60a5fa", fontSize: 10, fontWeight: 950, letterSpacing: ".08em" }
const hint: CSSProperties = { color: "#94a3b8", fontSize: 13, lineHeight: 1.45, margin: "2px 0 6px" }
const tabsStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(6,minmax(0,1fr))", gap: 4 }
const tab: CSSProperties = { minHeight: 42, border: 0, borderRadius: 11, background: "#111c2e", color: "#718096", fontSize: 10, fontWeight: 900, padding: "0 3px" }
const tabOn: CSSProperties = { ...tab, background: "#2563eb", color: "white" }
const row: CSSProperties = { width: "100%", minHeight: 46, border: "1px solid #24344c", borderRadius: 13, padding: "9px 11px", background: "rgba(2,6,23,.48)", color: "white", textAlign: "left", fontWeight: 850 }
const primary: CSSProperties = { minHeight: 46, border: 0, borderRadius: 13, background: "#2563eb", color: "white", fontWeight: 950, padding: "9px 10px" }
const action: CSSProperties = { ...primary, background: "#16243a" }
const danger: CSSProperties = { ...primary, background: "#991b1b" }
const three: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 7 }
const four: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(4,minmax(0,1fr))", gap: 7 }
const two: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 7 }
const formationGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(72px,1fr))", gap: 7 }
const summaryStrip: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 6, padding: 9, borderRadius: 13, background: "rgba(2,6,23,.48)", color: "#cbd5e1", fontSize: 11, fontWeight: 850, textAlign: "center" }
const pitch: CSSProperties = { position: "relative", width: "100%", height: "min(52vh,430px)", minHeight: 330, overflow: "hidden", borderRadius: 20, border: "2px solid rgba(255,255,255,.72)", background: "linear-gradient(180deg,#177245,#0d5f38)", touchAction: "manipulation" }
const pitchHelp: CSSProperties = { marginBottom: 7, padding: "8px 10px", borderRadius: 11, background: "rgba(37,99,235,.12)", color: "#bfdbfe", fontSize: 12, fontWeight: 800, textAlign: "center" }
const pitchFooter: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 6, marginTop: 7, color: "#94a3b8", fontSize: 10, fontWeight: 800 }
const token: CSSProperties = { position: "absolute", transform: "translate(-50%,-50%)", width: 68, minHeight: 54, border: "1px solid rgba(255,255,255,.28)", borderRadius: 16, color: "white", display: "grid", placeItems: "center", padding: "4px 5px", zIndex: 5, boxShadow: "0 7px 16px rgba(0,0,0,.28)", touchAction: "manipulation", WebkitTapHighlightColor: "transparent" }
const halfwayLine: CSSProperties = { position: "absolute", left: 0, right: 0, top: "50%", height: 2, background: "rgba(255,255,255,.58)" }
const centreCircle: CSSProperties = { position: "absolute", left: "50%", top: "50%", width: 90, height: 90, border: "2px solid rgba(255,255,255,.58)", borderRadius: "50%", transform: "translate(-50%,-50%)" }
const topBox: CSSProperties = { position: "absolute", left: "25%", right: "25%", top: 0, height: "15%", border: "2px solid rgba(255,255,255,.58)", borderTop: 0 }
const bottomBox: CSSProperties = { position: "absolute", left: "25%", right: "25%", bottom: 0, height: "15%", border: "2px solid rgba(255,255,255,.58)", borderBottom: 0 }
const liveHead: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }
const chooser: CSSProperties = { display: "grid", gap: 7, padding: 10, border: "1px solid #29405f", borderRadius: 15, background: "#101d30" }
const fair: CSSProperties = { display: "grid", gap: 4, borderRadius: 15, padding: 12, background: "rgba(16,185,129,.12)", border: "1px solid rgba(16,185,129,.3)" }
const playerRow: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 10px", borderRadius: 11, background: "rgba(2,6,23,.4)" }
const eventStyle: CSSProperties = { padding: "9px 10px", borderLeft: "3px solid #2563eb", background: "rgba(2,6,23,.36)", borderRadius: "0 10px 10px 0", color: "#dbeafe" }
