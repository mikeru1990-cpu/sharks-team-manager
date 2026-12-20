export type QuarterPlayer = { id: string; name: string; primaryPosition: string; secondaryPositions: string[]; slotRatings?: Record<string, number | null> }
export function quarterRoleLabel(player: QuarterPlayer, slot: string): string {
  const rating = player.slotRatings?.[slot]
  const labels = ['Avoid', 'Emergency cover', 'Developing / cover', 'Competent', 'Strong', 'Very strong']
  if (typeof rating === 'number' && Number.isInteger(rating) && rating >= 0 && rating <= 5) return `${rating}/5 · ${labels[rating]}`
  return player.primaryPosition && player.primaryPosition !== 'TBC' ? `Preferred: ${player.primaryPosition} · Not rated here` : 'Not rated here'
}
export type PositionRatings = { goalkeeper: number | null; defence: number | null; centre_mid: number | null; wide: number | null; striker: number | null }
export type PitchLayout = { key: string; x: number }[]
function wideMid(x: number, count: number) {
  return count >= 3 && (x < 25 || x > 75)
}
export function ratingsForSlots(profile: PositionRatings, slots: { key: string; x: number }[]) {
  const mids = slots.filter(s => roleGroup(s.key) === 'MID')
  return Object.fromEntries(slots.map(s => {
    const group = roleGroup(s.key)
    const role = group === 'GK' ? 'goalkeeper' : group === 'DEF' ? 'defence' : group === 'FWD' ? 'striker' : group === 'MID' ? (wideMid(s.x, mids.length) ? 'wide' : 'centre_mid') : null
    const value = role ? profile[role] : null
    return [s.key, typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 5 ? value : null]
  }))
}
export type QuarterPlan = { lineup: Record<string, string>; bench: string[] }
export type Recovery = { out:string[]; rest:string[]; quarter:number }
export type QuarterDraft = { recovery?:Recovery; plans: QuarterPlan[]; keeper: string; duration: number; signature: string; applied: number }
export function readQuarterDraft(raw: string | null, signature: string, players: QuarterPlayer[], slots: string[]): QuarterDraft | null {
  try {
    const saved = JSON.parse(raw ?? 'null') as QuarterDraft | null
    if (!saved || saved.signature !== signature || !players.some(p => p.id === saved.keeper)) return null
    if (![5, 10, 12, 12.5, 15, 17.5, 20, 22.5, 25, 30].includes(saved.duration) || !Number.isInteger(saved.applied) || saved.applied < 0 || saved.applied > 4) return null
    if (!Array.isArray(saved.plans) || saved.plans.length !== 4) return null
    const ids = new Set(players.map(p => p.id))
    if (!saved.plans.every(q => {
      if (!q || !q.lineup || typeof q.lineup !== 'object' || Array.isArray(q.lineup) || !Array.isArray(q.bench)) return false
      if (Object.keys(q.lineup).length !== slots.length || !slots.every(s => ids.has(q.lineup[s])) || q.lineup.GK !== saved.keeper) return false
      const all = [...Object.values(q.lineup), ...q.bench]
      return all.length === ids.size && new Set(all).size === ids.size && all.every(id => ids.has(id))
    })) return null
    const r=saved.recovery
    if (r && (![r.out,r.rest].every(list=>Array.isArray(list) && list.every(id=>ids.has(id) && id!==saved.keeper)) ||
      !Number.isInteger(r.quarter) || r.quarter<2 || r.quarter>4 ||
      saved.plans.some((q,i)=>i+1>=r.quarter && [...r.out,...(i+1===r.quarter?r.rest:[])].some(id=>!q.bench.includes(id))))) return null
    return saved
  } catch { return null }
}
export function roleGroup(role: string): string {
  const r = role.toUpperCase()
  if (r === 'GK') return 'GK'
  if (/^(DM|AM|CM|LM|RM|MID|M\d)/.test(r)) return 'MID'
  if (/^(D\d|DEF|CB|LB|RB|LDEF|RDEF|WB)/.test(r)) return 'DEF'
  if (/^(F\d|FWD|ST|CF|LW|RW)/.test(r)) return 'FWD'
  return r
}
export function roleFit(player: QuarterPlayer, slot: string) {
  const rating = player.slotRatings?.[slot]
  if (typeof rating === 'number' && Number.isInteger(rating) && rating >= 0 && rating <= 5) return rating === 0 ? -1000 : rating * 10
  const group = roleGroup(slot)
  if (roleGroup(player.primaryPosition) === group) return 2
  return player.secondaryPositions.some(p => roleGroup(p) === group) ? 1 : 0
}
export function preferredStriker(p: QuarterPlayer, slot: string) {
  if (roleGroup(slot) !== 'FWD') return false
  const rating = p.slotRatings?.[slot]
  return rating != null ? rating >= 4 : roleFit(p, slot) > 0
}
function spineLines(slots: string[], layout: PitchLayout) {
  const mids = slots.filter(s => roleGroup(s) === 'MID')
  const centre = mids.filter((s,i) => {
    const x = layout.find(t=>t.key===s)?.x
    return x == null ? mids.length < 3 || (i > 0 && i < mids.length-1) : !wideMid(x, mids.length)
  })
  return [slots.filter(s=>roleGroup(s)==='DEF'), centre]
}
function level(p: QuarterPlayer, slot: string) {
  const rating = p.slotRatings?.[slot]
  if (rating == null) return roleFit(p,slot)>0 ? 1 : 0
  return rating >= 4 ? 2 : rating >= 3 ? 1 : 0
}
export function spineReview(lineup: Record<string,string>, players: QuarterPlayer[], layout: PitchLayout = []) {
  return spineLines(Object.keys(lineup),layout).flatMap((line,i)=>{
    if (!line.length) return []
    const options = line.flatMap(slot=>{
      const player = players.find(p=>p.id===lineup[slot])
      return player ? [{player, slot, tier:level(player,slot)}] : []
    }).sort((a,b)=>roleFit(b.player,b.slot)-roleFit(a.player,a.slot))
    const anchor = options.sort((a,b)=>b.tier-a.tier)[0]
    return [{label:i===0?'Defence':'Centre mid', id:anchor?.player.id, tier:anchor?.tier ?? 0,
      rating:anchor?.player.slotRatings?.[anchor.slot]}]
  })
}
// One anchor per line. A competent pair of lines beats one strong and one unsupported.
// Across four quarters there are at most eight strong anchors.
function spineValue(back: number, centre: number) {
  return (back>0 ? 9 : 0) + (centre>0 ? 9 : 0) + Number(back===2) + Number(centre===2)
}
// Only explicit 1–2 ratings need support. Missing ratings are not evidence of ability.
function needsSupport(rating: number | null | undefined) {
  return rating === 1 || rating === 2
}
function supportCost(count: number, strongest: number) {
  // Prefer a 4+ partner, accept a 3, and spread development across lines.
  return count * (strongest >= 4 ? 0 : strongest === 3 ? 12 : 32) + Math.max(0,count-1)*18
}
export function partnerships(lineup: Record<string,string>, players: QuarterPlayer[]) {
  return ['DEF','MID'].flatMap(group=>{
    const line = Object.keys(lineup).filter(slot=>roleGroup(slot)===group)
    if (line.length < 2) return []
    const members = line.map(slot=>{
      const id = lineup[slot]
      return {id, rating:players.find(p=>p.id===id)?.slotRatings?.[slot] ?? 0}
    })
    const learners = members.filter(m=>needsSupport(m.rating)).map(m=>m.id)
    if (!learners.length) return []
    const partner = members.filter(m=>m.rating>=3).sort((a,b)=>b.rating-a.rating)[0]
    return [{label:group==='DEF'?'Defence':'Midfield', learners, partner:partner?.id,
      cost:supportCost(learners.length,partner?.rating ?? 0)}]
  })
}
// Optimise role fit across the whole selected side, instead of filling slots greedily.
function assignRoles(players: QuarterPlayer[], slots: string[], experience: Map<string, Set<string>>, lines: string[][]) {
  const groups = slots.map(roleGroup)
  const memo = new Map<number, { starters: number; coverFit: number; spine: number; score: number; ids: string[] }>()
  function solve(mask: number, back = 0, centre = 0, learners = 0, strongest = 0): { starters: number; coverFit: number; spine: number; score: number; ids: string[] } {
    const index = mask.toString(2).replace(/0/g, '').length
    if (index === slots.length) return { starters: 0, coverFit: 0, spine: spineValue(back,centre), score: 0, ids: [] }
    const key = ((mask * 9 + back * 3 + centre) * 11 + learners) * 6 + strongest
    const cached = memo.get(key); if (cached) return cached
    let best = { starters: -1, coverFit: 0, spine: -1, score: -Infinity, ids: [] as string[] }
    players.forEach((p, i) => {
      if (mask & (1 << i)) return
      if (p.slotRatings?.[slots[index]] === 0) return
      const slot = slots[index], group = roleGroup(slot)
      const tier = level(p,slot)
      // Slots are grouped so only the unfinished line needs to be in the memo key.
      const continues = groups[index+1] === group
      const paired = (group==='DEF' || group==='MID') && (continues || groups[index-1]===group)
      const rating = paired ? p.slotRatings?.[slot] ?? 0 : 0
      const count = learners + Number(needsSupport(rating))
      const anchor = Math.max(strongest,rating>=3 ? rating : 0)
      const penalty = continues ? 0 : supportCost(count,anchor)
      const rest = solve(mask | (1 << i),
        lines[0].includes(slot) ? Math.max(back,tier) : back,
        lines[1].includes(slot) ? Math.max(centre,tier) : centre,
        continues ? count : 0, continues ? anchor : 0)
      if (!Number.isFinite(rest.score)) return
      const spine = rest.spine
      const tried = experience.get(p.id)
      const preferred = preferredStriker(p, slot)
      const starters = rest.starters + Number(preferred)
      const coverFit = rest.coverFit + (group === 'FWD' && !preferred ? roleFit(p, slot) : 0)
      const suitable = group === 'FWD' ? preferred : (p.slotRatings?.[slot] ?? 0) >= 3
      const development = suitable && tried?.size && !tried.has(group) ? (group === 'DEF' ? 14 : 12) : 0
      const score = roleFit(p, slot) + development + rest.score - penalty
      // Keep first choices ahead of cover, then choose the best cover before rewarding variety.
      if (starters > best.starters || (starters === best.starters &&
          (coverFit > best.coverFit || (coverFit === best.coverFit &&
          (spine > best.spine || (spine === best.spine && score > best.score)))))) {
        best = { starters, coverFit, spine, score, ids: [p.id, ...rest.ids] }
      }
    })
    memo.set(key, best); return best
  }
  const result = solve(0)
  if (!Number.isFinite(result.score)) throw Error('This fair rotation cannot fill every position without a 0-rated role. Review the formation, ratings or match squad; no new plan was saved.')
  return { lineup: Object.fromEntries(result.ids.map((id, i) => [slots[i], id])), spine: result.spine }
}
export function buildQuarterPlan(players: QuarterPlayer[], slots: string[], keeper: string, layout: PitchLayout = []): QuarterPlan[] {
  if (!slots.includes('GK') || new Set(slots).size !== slots.length || slots.length > 11 || slots.length < 2) throw Error('Choose a valid formation.')
  if (new Set(players.map(p => p.id)).size !== players.length || !players.some(p => p.id === keeper)) throw Error('Choose a goalkeeper from this match squad.')
  if (players.length < slots.length) throw Error(`Select at least ${slots.length} players in Squad.`)
  const outfield = players.filter(p => p.id !== keeper)
  const fieldSlots = slots.filter(s => s !== 'GK')
  if (outfield.length > 2 * fieldSlots.length) throw Error('Too many players for half a game each with a fixed goalkeeper. Reduce the squad or change format.')
  if (players.find(p=>p.id===keeper)?.slotRatings?.GK === 0) throw Error('Choose a goalkeeper who is not rated Avoid.')
  const lines = spineLines(fieldSlots,layout)
  const groups = Array.from(new Set(fieldSlots.map(roleGroup)))
  const grouped = groups.flatMap(group=>fieldSlots.filter(slot=>roleGroup(slot)===group))
  const threats = new Set(outfield.filter(p=>fieldSlots.some(s=>preferredStriker(p, s))).map(p=>p.id))
  // Cycle through the bench in order. No consecutive rests and at most one quarter difference.
  const rests = outfield.length - fieldSlots.length
  let best: QuarterPlan[] | undefined, bestScore = -Infinity, fewestCovers = Infinity, bestSpine = -1
  const order = [...outfield].sort((a,b)=>a.id.localeCompare(b.id))
  let seed = 37
  const attempts = rests === 0 ? 1 : fieldSlots.length <= 6 ? 80 : 8
  for (let attempt=0; attempt<attempts; attempt++) {
    if (attempt) for (let n=order.length-1;n>0;n--) {
      seed = Math.imul(seed,1664525) + 1013904223 >>> 0
      const k = Math.floor(seed / 4294967296 * (n+1))
      ;[order[n], order[k]] = [order[k], order[n]]
    }
    let covers = 0, spine = 0
    const experience = new Map(outfield.map(p => [p.id, new Set<string>()]))
    const plans: QuarterPlan[] = [], strengths:number[] = [], attack:number[] = []
    for (let q=0;q<4;q++) {
      const bench = Array.from({length:rests},(_,i)=>order[(q*rests+i)%order.length].id)
      const side = outfield.filter(p=>!bench.includes(p.id))
      let assigned: Record<string,string>
      try {
        const result = assignRoles(side,grouped,experience,lines)
        assigned = Object.fromEntries(fieldSlots.map(slot=>[slot,result.lineup[slot]]))
        spine += result.spine
      }
      catch (error) { if (attempt===attempts-1 && !best) throw error; break }
      let strength = 0
      for (const slot of fieldSlots) {
        const p = side.find(p=>p.id===assigned[slot])!
        experience.get(p.id)!.add(roleGroup(slot))
        if (roleGroup(slot) === 'FWD' && !preferredStriker(p, slot)) covers++
        strength += roleFit(p,slot)
      }
      strengths.push(strength)
      attack.push(side.filter(p=>threats.has(p.id)).length)
      plans.push({lineup:{GK:keeper,...assigned},bench})
    }
    if (plans.length!==4) continue
    const supportPenalty = plans.flatMap(q=>partnerships(q.lineup,players)).reduce((sum,p)=>sum+p.cost,0)
    const score = strengths.reduce((a,b)=>a+b,0) + 3*Math.min(...strengths) - supportPenalty
      - 40*(Math.max(...attack)-Math.min(...attack))
      + 6*Array.from(experience.values()).reduce((n,roles)=>n+roles.size,0)
    if (covers < fewestCovers || (covers === fewestCovers && (spine > bestSpine || (spine === bestSpine && score > bestScore)))) {
      best = plans; bestScore = score; fewestCovers = covers; bestSpine = spine
    }
  }
  if (!best) throw Error('No suitable rotation found. Review the squad and position ratings.')
  return best
}
export function planWarnings(plans: QuarterPlan[], players: QuarterPlayer[], slots: string[], keeper: string) {
  const warnings: string[] = []
  const counts = players.filter(p => p.id !== keeper).map(p => plans.filter(q => Object.values(q.lineup).includes(p.id)).length)
  if (counts.length && Math.max(...counts) - Math.min(...counts) > 1) warnings.push('Outfield playing time differs by more than one quarter. Review the plan.')
  players.forEach(p => {
    if (plans.some((q, i) => i > 0 && q.bench.includes(p.id) && plans[i - 1].bench.includes(p.id))) warnings.push(`${p.name}: consecutive quarters on the bench.`)
  })
  plans.forEach((q, i) => {
    const forwards = slots.filter(s => roleGroup(s) === 'FWD')
    const restedThreats = players.filter(p => q.bench.includes(p.id) && forwards.some(s => (p.slotRatings?.[s] ?? 0) >= 4))
    if (restedThreats.length >= 2) warnings.push(`Q${i+1}: ${restedThreats.map(p=>p.name).join(', ')} are strong at striker and resting together. Check your attacking options.`)
    slots.filter(s => s !== 'GK').forEach(s => {
      const p = players.find(p => p.id === q.lineup[s])
      if (!p) return
      const rating = p.slotRatings?.[s]
      if (rating === 0) warnings.push(`Q${i + 1}: ${p.name} at ${s} is rated 0 — avoid. Change this position before applying.`)
      else if (rating === 1 || rating === 2) warnings.push(`Q${i + 1}: ${p.name} at ${s} is rated ${rating}/5 — ${rating === 1 ? 'emergency cover' : 'developing / cover'}.`)
      else if (rating == null && !roleFit(p, s)) warnings.push(`Q${i + 1}: check ${p.name} at ${s}; no rating or matching preferred role.`)
    })
  })
  return warnings
}

export type MatchFocus = 'Protect' | 'Balance' | 'Attack'

// Keep the planned substitutions intact. Limit instructions to one positional swap per quarter.
export function adjustRemaining(plans: QuarterPlan[], applied: number, players: QuarterPlayer[], layout: PitchLayout, focus: MatchFocus) {
  if (plans.length!==4 || !Number.isInteger(applied) || applied<1 || applied>3 ||
      players.some(p=>plans.filter(q=>Object.values(q.lineup).includes(p.id)).length<2))
    throw Error('Check the applied quarter and minimum minutes before adjusting.')
  const byId = new Map(players.map(p=>[p.id,p]))
  return plans.map((plan,index)=>{
    if (index<applied) return plan
    const original = plan.lineup
    const slots = Object.keys(original).filter(s=>s!=='GK')
    const centre = spineLines(slots,layout)[1]
    const weight = (slot:string) => {
      const group = roleGroup(slot)
      if (focus==='Protect') return group==='DEF' ? 3 : centre.includes(slot) ? 2 : 1
      if (focus==='Attack') return group==='FWD' ? 3 : group==='MID' ? 2 : 1
      return 1
    }
    const anchors = spineReview(original,players,layout)
    const pairs = partnerships(original,players)
    let best = plan, gain = 0
    for (let i=0;i<slots.length;i++) for (const b of slots.slice(i+1)) {
      const a = slots[i], left = byId.get(original[a]), right = byId.get(original[b])
      if (!left || !right) continue
      const aa=left.slotRatings?.[a], bb=right.slotRatings?.[b]
      const ab=left.slotRatings?.[b], ba=right.slotRatings?.[a]
      if (aa==null || bb==null || !ab || !ba || ab<Math.min(3,bb) || ba<Math.min(3,aa)) continue
      if ((preferredStriker(left,a) && !preferredStriker(right,a)) ||
          (preferredStriker(right,b) && !preferredStriker(left,b))) continue
      const improvement = (ba-aa)*weight(a)+(ab-bb)*weight(b)
      if (improvement<=gain) continue
      const lineup = {...original,[a]:right.id,[b]:left.id}
      if (spineReview(lineup,players,layout).some((line,j)=>line.tier<anchors[j].tier)) continue
      if (partnerships(lineup,players).some(pair=>pair.cost>(pairs.find(p=>p.label===pair.label)?.cost ?? 0))) continue
      gain = improvement
      best = {...plan,lineup}
    }
    return best
  })
}

export function recoverRotation(plans:QuarterPlan[], players:QuarterPlayer[], layout:PitchLayout,
  recovery:Recovery, played:Record<string,number>, secondsPerQuarter:number) {
  const start=recovery.quarter-1
  if (plans.length!==4 || ![1,2,3].includes(start)) throw Error('Select a break after Q1, Q2 or Q3.')
  const keeper=plans[0].lineup.GK
  const slots=Object.keys(plans[0].lineup).filter(s=>s!=='GK')
  if (players.length>10 || slots.length>6) throw Error('Recovery supports up to 7-a-side with ten selected players.')
  if ([...recovery.out,...recovery.rest].includes(keeper)) throw Error('Use Live to change the fixed goalkeeper.')
  const field=players.filter(p=>p.id!==keeper && !recovery.out.includes(p.id))
  if (field.filter(p=>!recovery.rest.includes(p.id)).length<slots.length)
    throw Error('Too few available players to fill the next quarter. Use Live for manual changes.')
  const grouped=Array.from(new Set(slots.map(roleGroup))).flatMap(g=>slots.filter(s=>roleGroup(s)===g))
  const lines=spineLines(slots,layout)
  const experience=new Map(field.map(p=>[p.id,new Set<string>()]))
  for (const q of plans.slice(0,start)) for (const s of slots) experience.get(q.lineup[s])?.add(roleGroup(s))
  type Option={plan:QuarterPlan; mask:number; cost:number; covers:number}
  const options:Option[]=[]
  // Solve each eligible six once, then compare all remaining bench schedules.
  for (let mask=1;mask<1<<field.length;mask++) {
    const side=field.filter((_,i)=>mask & (1<<i))
    if (side.length!==slots.length) continue
    let result
    try { result=assignRoles(side,grouped,experience,lines) } catch { continue }
    const lineup={GK:keeper,...result.lineup} as Record<string,string>
    const bench=players.filter(p=>!Object.values(lineup).includes(p.id)).map(p=>p.id)
    const covers=slots.filter(s=>roleGroup(s)==='FWD' && !preferredStriker(side.find(p=>p.id===lineup[s])!,s)).length
    const cost=partnerships(lineup,players).reduce((n,p)=>n+p.cost,0)-result.spine*20-
      slots.reduce((n,s)=>n+roleFit(side.find(p=>p.id===lineup[s])!,s),0)
    options.push({plan:{lineup,bench},mask,cost,covers})
  }
  const totals=field.map(p=>played[p.id]??0)
  const stack:QuarterPlan[]=[]
  let best:QuarterPlan[]|undefined, deficit=Infinity, coverCount=Infinity, score=Infinity
  function search(index:number, previous:number, covers:number, cost:number) {
    if (index===4) {
      let missing=0
      for (const t of totals) {
        missing+=Math.max(0,secondsPerQuarter*2-t)
        cost+=20*(t/secondsPerQuarter)**2
      }
      if (missing<deficit || (missing===deficit && (covers<coverCount || (covers===coverCount && cost<score)))) {
        best=[...plans.slice(0,start),...stack]; deficit=missing; coverCount=covers; score=cost
      }
      return
    }
    for (const o of options) {
      if (index===start && recovery.rest.some(id=>!o.plan.bench.includes(id))) continue
      let penalty=0
      for (let i=0;i<field.length;i++) {
        if (o.mask & (1<<i)) totals[i]+=secondsPerQuarter
        else if (!(previous & (1<<i))) penalty+=60
      }
      for (const s of slots) if (plans[index].lineup[s]!==o.plan.lineup[s]) penalty+=5
      stack.push(o.plan)
      search(index+1,o.mask,covers+o.covers,cost+penalty+o.cost)
      stack.pop()
      for (let i=0;i<field.length;i++) if (o.mask & (1<<i)) totals[i]-=secondsPerQuarter
    }
  }
  search(start,field.reduce((mask,p,i)=>plans[start-1].bench.includes(p.id)?mask:mask|(1<<i),0),0,0)
  if (!best) throw Error('No suitable cover without an avoided position. Review the available players.')
  return best
}
