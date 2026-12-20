"use client"

import { useEffect, useState, type CSSProperties } from 'react'
import { recoverRotation, type Recovery, adjustRemaining, type MatchFocus, partnerships, spineReview, type PitchLayout, preferredStriker, roleGroup, buildQuarterPlan, planWarnings, readQuarterDraft, quarterRoleLabel, type QuarterPlan, type QuarterPlayer } from '../../lib/quarterPlanner'

function importRotation(text: string, players: QuarterPlayer[], slots: string[]): QuarterPlan[] {
  const codes: Record<string,string> = { back:'D', middle:'M', front:'F', sub:'S', gk:'G' }
  const norm = (v:string) => v.trim().toLowerCase().replace(/[’']/g, "'").replace(/[‐‑–]/g, '-')
  const groupsBySlot = slots.map(slot => slot === 'GK' ? 'G' : /^D\d+$/.test(slot) ? 'D' : /^(M|DM|AM)\d+$/.test(slot) ? 'M' : /^F\d+$/.test(slot) ? 'F' : '')
  if (groupsBySlot.includes('') || groupsBySlot.filter(g=>g==='G').length !== 1) throw Error('Choose a formation with one goalkeeper and recognised outfield positions.')
  if (players.length < slots.length) throw Error('Select at least '+slots.length+' players in Squad.')
  const rows = new Map<string,string[]>()
  for (const line of text.split(/\r?\n/)) {
    const clean = line.replace(/🔄|\*|\|/gu,' ').trim().replace(/^[-•]\s*/, '').replace(/[.]$/, '')
    const m = clean.match(/^(.+?)[:\s]+((?:(?:back|middle|front|sub|gk)(?:\s*(?:→|->)\s*|\s+)){3}(?:back|middle|front|sub|gk))$/i)
    if (!m) continue
    const label = norm(m[1]), exact = players.filter(p=>norm(p.name) === label)
    const matches = exact.length ? exact : players.filter(p=>norm(p.name).startsWith(label+' '))
    if (matches.length !== 1) throw Error('Select the matching squad and use a unique player name for '+m[1]+'.')
    const roles = m[2].toLowerCase().match(/back|middle|front|sub|gk/g)!.map(r=>codes[r])
    const id = matches[0].id, old = rows.get(id)
    if (old && old.join() !== roles.join()) throw Error('Conflicting rows for '+m[1]+'.')
    rows.set(id,roles)
  }
  if (rows.size !== players.length) throw Error('Include all '+players.length+' selected players, with four roles each.')
  for (const roles of rows.values()) if (roles.includes('G') && !roles.every(r=>r==='G')) throw Error('Keep the same goalkeeper in all four quarters.')
  return [0,1,2,3].map(i=>{
    const ids=(r:string)=>Array.from(rows).filter(([,roles])=>roles[i]===r).map(([id])=>id)
    const lineup: Record<string,string> = {}
    for (const [code,label] of [['G','goalkeeper'],['D','back'],['M','middle'],['F','front']]) {
      const available=ids(code), positions=slots.filter((_,n)=>groupsBySlot[n]===code)
      if (available.length !== positions.length) throw Error('Check Q'+(i+1)+': expected '+positions.length+' '+label+', found '+available.length+'.')
      positions.forEach((slot,n)=>{lineup[slot]=available[n]})
    }
    return {lineup, bench:ids('S')}
  })
}
function journeyRole(slot?:string) {
  return !slot ? 'Sub' : slot==='GK' ? 'GK' : /^D\d/.test(slot) ? 'Back' : /^(M|AM|DM)/.test(slot) ? 'Middle' : /^F\d/.test(slot) ? 'Front' : slot
}

function previewSwap(plans:QuarterPlan[], index:number, first:string, second:string, players:QuarterPlayer[], duration:number, layout:PitchLayout) {
  const q=plans[index]
  if (!q || first===second || [first,second].includes(q.lineup.GK)) return null
  const role=(id:string)=>Object.keys(q.lineup).find(slot=>q.lineup[slot]===id)
  const a=role(first), b=role(second)
  if ((!a && !b) || (!a && !q.bench.includes(first)) || (!b && !q.bench.includes(second))) return null
  const swap=(id:string)=>id===first?second:id===second?first:id
  const lineup=Object.fromEntries(Object.entries(q.lineup).map(([slot,id])=>[slot,swap(id)]))
  const next=plans.map((plan,i)=>i===index?{lineup,bench:q.bench.map(swap)}:plan)
  const lines=['Q'+(index+1)+' · Review swap']
  let delta=0, complete=true
  for (const id of [first,second]) {
    const p=players.find(player=>player.id===id)
    if (!p) return null
    const from=role(id), to=role(swap(id))
    const total=next.filter(plan=>Object.values(plan.lineup).includes(id)).length*duration
    const label=(slot?:string)=>slot?journeyRole(slot)+' ('+slot+')':'Sub'
    lines.push(p.name+': '+label(from)+' → '+label(to)+' · '+total+' min')
    if (total<2*duration) lines.push('Below '+2*duration+' min. Fix before applying the plan.')
    const rating=to?p.slotRatings?.[to]:null
    if (to && roleGroup(to)==='FWD' && !preferredStriker(p,to)) lines.push(p.name+' would be cover at striker. Check before saving.')
    if (to && rating!=null && rating<=2) lines.push(quarterRoleLabel(p,to))
    if (from) {
      const old=p.slotRatings?.[from], replacement=players.find(player=>player.id===swap(id))?.slotRatings?.[from]
      if (old==null || replacement==null) complete=false
      else delta+=replacement-old
    }
  }
  const original = partnerships(q.lineup,players)
  for (const pair of partnerships(lineup,players)) {
    const prior = original.find(p=>p.label===pair.label)
    if (pair.cost > (prior?.cost ?? 0)) lines.push(pair.label + ': ' + (pair.learners.length>1
      ? 'several players need support together.' : pair.partner ? 'only competent cover remains.' : 'no rated partner at 3/5 or above.'))
  }
  const before = spineReview(q.lineup,players,layout)
  spineReview(lineup,players,layout).forEach((line,i)=>{
    if (line.tier < before[i].tier) lines.push(line.label + (line.tier ? ': now relying on cover.' : ': no competent anchor. Review this swap.'))
  })
  lines.push(complete?'Position ratings: '+(delta>0?'+':'')+delta+' overall.':'Missing ratings — check position fit.')
  lines.push('Save this swap to the draft?')
  return {next,summary:lines.join('\n')}
}

type Props = {
  matchState?: { atBreak?:boolean; ours:number; theirs:number; played:Record<string,number>; live:string[]; seconds:number; period:number; periods:number }
  layout?: PitchLayout
  matchMinutes?: number
  ratingsPending?: boolean
  players: QuarterPlayer[]; slots: string[]; storageKey: string; locked: boolean; running: boolean; finished: boolean
  onApply: (plan: QuarterPlan, quarter: number) => boolean
}
const card: CSSProperties = { padding: 16, borderRadius: 16, border: '1px solid #334155', background: '#0f172a', display: 'grid', gap: 12 }
const control: CSSProperties = { minHeight: 44, padding: 10, borderRadius: 10, background: '#1e293b', color: 'white', border: '1px solid #64748b', width: '100%', fontSize: 16 }
export default function QuarterPlanner({ matchState, layout = [], matchMinutes, players, slots, storageKey, locked, running, finished, onApply, ratingsPending = false }: Props) {
  const signature = JSON.stringify([players.map(p => [p.id, p.primaryPosition, p.secondaryPositions]).sort(), slots])
  const key = `${storageKey}:quarters-v1`
  const [keeper, setKeeper] = useState(players.find(p => p.primaryPosition === 'GK')?.id ?? '')
  const [manualDuration, setDuration] = useState(15)
  const duration = matchMinutes ? matchMinutes / 4 : manualDuration
  const stamp = (n:number) => Math.floor(n) + (n%1 ? ':30' : ':00')
  const [plans, setPlans] = useState<QuarterPlan[]>([])
  const [savedSignature, setSavedSignature] = useState('')
  const [quarter, setQuarter] = useState(0)
  const [applied, setApplied] = useState(0)
  const [recovery,setRecovery]=useState<Recovery>()
  const [edits,setEdits]=useState<Record<string,string>>({})
  const [message, setMessage] = useState('')
  const [rotationText, setRotationText] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    try {
      const saved = readQuarterDraft(localStorage.getItem(key), signature, players, slots)
      if (saved) {
        setPlans(saved.plans); setKeeper(saved.keeper); setSavedSignature(saved.signature)
        setDuration(saved.duration)
        setApplied(saved.applied); setRecovery(saved.recovery)
        setQuarter(locked ? Math.min(saved.applied, 3) : 0)
      }
    } catch { /* Invalid device drafts are ignored. */ }
    setReady(true)
  }, [key])
  const valid = plans.length === 4 && savedSignature === signature && players.some(p => p.id === keeper)
  useEffect(() => {
    if (!ready || !valid) return
    try { localStorage.setItem(key, JSON.stringify({ plans, keeper, duration, signature, applied, recovery })) }
    catch { setMessage('This device could not save the quarter plan. Keep this screen open.') }
  }, [plans, keeper, duration, signature, applied, key, ready, valid, recovery])
  const name = (id: string) => players.find(p => p.id === id)?.name ?? 'Unknown player'
  function generate() {
    try {
      if (plans.length && !window.confirm('Replace the saved four-quarter plan?')) return
      setPlans(buildQuarterPlan(players, slots, keeper, layout)); setSavedSignature(signature); setRecovery(undefined); setApplied(0); setQuarter(0); setMessage('Plan created. Review positions and playing time before using it.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not create the plan.') }
  }
  const [pick,setPick] = useState<{index:number; id:string; plan:QuarterPlan} | null>(null)
  function review(index:number, first:string, second:string) {
    setPick(null)
    if (locked || !valid || finished || running) return
    const change = previewSwap(plans,index,first,second,players,duration,layout)
    if (!change) return
    if (!window.confirm(change.summary)) return
    setQuarter(index)
    setRecovery(undefined); setApplied(0)
    setMessage('Q'+(index+1)+' adjusted. Use Q1 again before kick-off.')
    setPlans(change.next)
  }
  function token(index:number,id:string) {
    const plan=plans[index]
    const fixed=locked || running || finished || id===keeper
    const selected=pick?.plan===plan && pick.id===id
    const substitute=plan.bench.includes(id)
    return <button type="button" key={id} disabled={fixed} draggable={!fixed}
      aria-label={'Q'+(index+1)+' '+name(id)+(substitute?' substitute':'')} aria-pressed={selected}
      onClick={()=>{
        setQuarter(index)
        if (pick?.plan===plan) review(index,pick.id,id)
        else setPick({index,id,plan})
      }}
      onDragStart={e=>{e.dataTransfer.setData('text/plain','rotation'); e.dataTransfer.effectAllowed='move'; setPick({index,id,plan})}}
      onDragOver={e=>{if(!fixed && pick?.plan===plan) e.preventDefault()}}
      onDragEnd={()=>setPick(null)}
      onDrop={e=>{e.preventDefault(); if(!fixed && pick?.plan===plan) review(index,pick.id,id)}}
      style={{minHeight:44,minWidth:0,border:selected?'3px solid white':'1px solid transparent',background:selected?'#2563eb':id===keeper?'#fee293':substitute?'#344762':'#f1f5ff',color:selected||substitute?'white':'#102039',padding:'5px 6px',borderRadius:8,fontSize:13,fontWeight:700,overflowWrap:'anywhere',cursor:fixed?'default':'grab'}}>
      {shortName(id)}
    </button>
  }
  const forwards = slots.filter(s=>roleGroup(s)==='FWD')
  const preferred = players.filter(p=>p.id!==keeper && forwards.some(s=>preferredStriker(p,s)))
  const warnings = valid ? planWarnings(plans, players, slots, keeper) : []
  const current = plans[quarter]
  const played = (id:string) => plans.filter(q=>Object.values(q.lineup).includes(id)).length
  const short = valid ? players.filter(p=>played(p.id)<2) : []
  function shortName(id:string) {
    const full=name(id), first=full.split(' ')[0]
    return players.filter(p=>p.name.split(' ')[0]===first).length>1 ? full : first
  }
  const suggested = !matchState || matchState.ours===matchState.theirs ? 'Balance' : matchState.ours>matchState.theirs ? 'Protect' : 'Attack'
  const behindClock = matchState && (matchState.periods===4 && matchState.period>applied || matchState.seconds>applied*duration*60+60)
  const atRisk = matchState && valid ? players.filter(p=>{
    const remaining = plans.slice(applied).filter(q=>Object.values(q.lineup).includes(p.id)).length
    const currentLeft = !(matchState.atBreak && matchState.periods===4) && matchState.live.includes(p.id)
      ? Math.max(0,applied*duration*60-matchState.seconds) : 0
    return (matchState.played[p.id] ?? 0)+currentLeft+remaining*duration*60 < duration*120
  }) : []
  const status=(id:string)=>edits[id] ?? (recovery?.out.includes(id)?'out':recovery?.quarter===applied+1 && recovery.rest.includes(id)?'rest':'available')
  function recover() {
    if (!matchState || running || finished || !locked || ratingsPending || !valid || applied<1 || applied>3) return
    const ids=(value:string)=>players.filter(p=>p.id!==keeper && status(p.id)===value).map(p=>p.id)
    const request={out:ids('out'),rest:ids('rest'),quarter:applied+1}
    try {
      const seconds=duration*60
      const elapsed=matchState.seconds
      const currentLeft=matchState.atBreak && matchState.periods===4 ? 0 : Math.max(0,applied*seconds-elapsed)
      const playedNow=Object.fromEntries(players.map(p=>[p.id,(matchState.played[p.id]??0)+(matchState.live.includes(p.id)?currentLeft:0)]))
      const revised=recoverRotation(plans,players,layout,request,playedNow,seconds)
      const future=revised.slice(applied)
      const summary=future.map((q,i)=>'Q'+(applied+i+1)+' · '+slots.map(s=>s+' '+shortName(q.lineup[s])).join(', ')+'\nBench: '+(q.bench.map(shortName).join(', ')||'none'))
      const totals=players.map(p=>{
        const total=playedNow[p.id]+seconds*future.filter(q=>!q.bench.includes(p.id)).length
        return shortName(p.id)+': '+Math.floor(total/60)+':'+String(total%60).padStart(2,'0')+(request.out.includes(p.id)?' · out':total<seconds*2?' · BELOW HALF':'')
      })
      if (!window.confirm([...summary,'Projected minutes (current lineup until break):',...totals,'Save remaining quarters? Live players stay unchanged.'].join('\\n'))) return
      setPlans(revised); setRecovery(request); setEdits({}); setQuarter(applied); setPick(null)
      setMessage('Updated from Q'+(applied+1)+'. Review and apply at the break.')
    } catch(e) {window.alert(e instanceof Error?e.message:'Check availability.')}
  }
  function previewFocus(focus:MatchFocus) {
    if (!valid || running || finished || !locked || behindClock || ratingsPending || short.length) return
    const next = adjustRemaining(plans,applied,players,layout,focus)
    const changes = next.flatMap((q,i)=>{
      const changed = slots.filter(s=>q.lineup[s]!==plans[i].lineup[s])
      if (!changed.length) return []
      return ['Q'+(i+1)+': '+changed.map(s=>shortName(q.lineup[s])+' → '+s).join(' · ')]
    })
    if (!changes.length) {
      window.alert('Keep the current plan. No better rated swap found with the same subs and support.')
      return
    }
    if (!window.confirm([focus+' · Review remaining quarters', ...changes,
      'Keeper, subs and planned minutes stay the same.',
      ...(atRisk.length ? ['Check live minutes: '+atRisk.map(p=>shortName(p.id)).join(', ')] : []),
      'Save to the plan? Apply each quarter separately.'].join('\\n'))) return
    setPlans(next); setQuarter(applied); setPick(null)
    setMessage(focus+' saved to the plan. Apply Q'+(applied+1)+' at the break.')
  }
  return <section style={card} aria-label="Four-quarter planner">
    <h2 style={{ margin: 0 }}>Four-quarter planner</h2>
    <p style={{ margin: 0, color: '#cbd5e1' }}>Minimum: {duration*2} min each. The keeper stays on. Aim for one strong defender and one strong central midfielder each quarter. Amber shows cover or a position to review.</p>
    <strong>{players.length} selected · {slots.length} on pitch · {players.length >= slots.length ? (players.length - slots.length)+' on the bench each quarter' : 'Select '+(slots.length-players.length)+' more in Squad'}</strong>
    {!!forwards.length && !ratingsPending && <div style={{color:'#e2e8f0'}}>
      <strong>First-choice strikers: </strong>{preferred.map(p=>shortName(p.id)).join(', ') || 'None selected — check ratings'}
      <small style={{display:'block'}}>4–5/5 first. Where unrated, we use listed positions. Others cover gaps in the rotation.</small>
    </div>}
    <label>Fixed goalkeeper<select style={control} value={keeper} disabled={locked} onChange={e => { setKeeper(e.target.value); setSavedSignature('') }}><option value="">Choose goalkeeper</option>{players.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {matchMinutes ? <span>{matchMinutes} min · 4 × {stamp(duration)}</span> : <label>Minutes per quarter<select style={control} value={duration} disabled={locked} onChange={e => setDuration(Number(e.target.value))}>{[5,10,12,15,20,25,30].map(n => <option key={n} value={n}>{n} minutes</option>)}</select></label>}
    <button style={control} disabled={!ready || locked || !keeper || ratingsPending || players.length < slots.length} onClick={generate}>{plans.length ? 'Rebuild four quarters' : 'Build four quarters'}</button>
    {!locked && <details><summary style={{padding:'10px 0'}}>Use a coach-written rotation</summary>
      <label>Paste one row for each of your {players.length} selected players, one per line, e.g. Player: Front → Back → Middle → Sub<textarea style={control} rows={6} value={rotationText} onChange={e=>setRotationText(e.target.value)} /></label>
      <button style={control} disabled={!ready || !rotationText.trim()} onClick={()=>{
        try {
          const imported=importRotation(rotationText,players,slots)
          if (plans.length && !window.confirm('Replace the saved plan with these coach-written quarters?')) return
          setKeeper(imported[0].lineup.GK);setPlans(imported);setSavedSignature(signature);setQuarter(0);setRecovery(undefined); setApplied(0)
          setMessage('Coach rotation loaded. Within each role, names fill formation slots in row order. Review the pitch positions before using Q1.')
        } catch(e){setMessage(e instanceof Error ? e.message : 'Check the rotation rows.')}
      }}>Load coach rotation</button></details>}
    {message && <p role="status">{message}</p>}
    {plans.length > 0 && !valid && <p role="alert">Squad or formation has changed. Rebuild the plan before using it.</p>}
    {!plans.length && locked && <p>Create a quarter plan before kick-off. Use Live for this match’s substitutions.</p>}
    {valid && <>
      {locked && !finished && matchState && applied>0 && applied<4 && <div style={{background:'#102641',padding:12,borderRadius:12}}>
        {slots.length<=7 && players.length<=10 && <details style={{marginBottom:12}}>
          <summary style={{padding:'14px 0',cursor:'pointer',fontWeight:800}}>Recover rotation · Q{applied+1} onwards</summary>
          <p>For an immediate change, use Live → Subs first. Update selected outfield players here. The keeper stays fixed.</p>
          {players.filter(p=>p.id!==keeper).map(p=><label key={p.id} style={{display:'block',marginBottom:8}}>{p.name}
            <select style={control} value={status(p.id)} onChange={e=>setEdits({...edits,[p.id]:e.target.value})}>
              <option value="available">Available / arrived</option>
              <option value="rest">Rest Q{applied+1} only</option>
              <option value="out">Out for the match</option>
            </select></label>)}
          <button type="button" style={control} disabled={running || ratingsPending || !!behindClock} onClick={recover}>Preview revised quarters</button>
          {running && <p>Pause the clock to recover.</p>}
        </details>}
        <strong>Adjust from Q{applied+1} · Us {matchState.ours}–{matchState.theirs} Them</strong>
        <p style={{margin:'8px 0'}}>{behindClock ? 'Clock ahead of plan. Check Live before changing positions.' :
          running ? 'Pause at the break to review changes.' : 'Suggested: '+suggested+' · Preview position swaps only. Subs stay fixed.'}</p>
        {atRisk.length>0 && <p role="alert" style={{color:'#fde68a'}}>May finish below {duration*2} min: {atRisk.map(p=>shortName(p.id)).join(', ')}. Check subs in Live.</p>}
        <div style={{display:'flex',gap:5}}>
          {(['Protect','Balance','Attack'] as const).map(focus=><button type="button" key={focus}
            disabled={!!behindClock || running || ratingsPending || short.length>0}
            style={{...control,padding:4,flex:1,fontSize:15,background:focus===suggested?'#1d4ed8':'#1e293b'}}
            onClick={()=>previewFocus(focus)}>{focus}</button>)}
        </div>
      </div>}
      <p role="status" style={{ margin: 0, color: '#bfdbfe' }}>{finished ? 'Match completed.' : locked ? applied === 4 ? 'Q4 applied — all planned changes completed.' : applied > 0 ? `Next change: Q${applied + 1}.${running ? ' Pause the clock in Live first.' : ' Match paused — ready to apply.'}` : 'Q1 was not applied before kick-off. Use Live for substitutions.' : applied === 1 ? 'Q1 is ready in Lineup.' : 'Review all quarters, then use Q1 as your starting lineup.'}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 6 }}>{plans.map((_, i) => <button key={i} style={{ ...control, background: i === quarter ? '#1d4ed8' : '#1e293b' }} aria-pressed={quarter === i} onClick={() => setQuarter(i)}>Q{i + 1}</button>)}</div>
      <div role="status" style={{color:short.length?'#fcd34d':'#86efac',fontWeight:700}}>
        {short.length ? 'Below half a game: '+short.map(p=>p.name).join(', ')+(locked && recovery ? '. Review before applying.' : '. Adjust before applying.') : '✓ Everyone planned for at least '+duration*2+' min'}
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,285px),1fr))',gap:10}}>
        {!locked && <small style={{gridColumn:'1/-1'}}>Tap two names or drag one onto another within a quarter. Tap the selected name again to cancel. The keeper stays fixed.</small>}
        {plans.map((q,i)=><div key={i}
          style={{...control,padding:10,border:quarter===i?'2px solid #93c5fd':'2px solid #334155',background:'#102039'}}>
          <button type="button" aria-pressed={quarter===i} onClick={()=>{setQuarter(i);setPick(null)}} style={{...control,display:'flex',justifyContent:'space-between',marginBottom:8}}><b>Q{i+1}{i===0?' · Starting side':''}</b>{stamp(i*duration)}–{stamp((i+1)*duration)}</button>
          <span style={{display:'grid',gap:10,padding:'12px 4px',border:'1px solid #6ba894',borderRadius:8,background:'linear-gradient(#13594a 49.5%,#6ba894 50%,#13594a 50.5%)'}}>
            {Array.from(new Set(slots.map(slot=>slot.replace(/\d+$/,'')))).reverse().map(line=>
              <span key={line} style={{display:'flex',justifyContent:'space-evenly',gap:3}}>
                {slots.filter(slot=>slot.replace(/\d+$/,'')===line).map(slot=>
                  token(i,q.lineup[slot]))}
              </span>)}
          </span>
          {!ratingsPending && spineReview(q.lineup,players,layout).map(line=>
            <span key={line.label} style={{display:'block',textAlign:'left',fontSize:13,background:line.tier===2?'#dcfce7':'#fef3c7',color:line.tier===2?'#14532d':'#78350f',padding:6,borderRadius:6,marginTop:4}}>
              <strong>{line.label}</strong> · {line.id && shortName(line.id)} · {line.rating==null?'Unrated':line.rating+'/5'}{line.tier===2?'':line.tier===1?' · Cover':' · Review'}
            </span>)}
          {!ratingsPending && partnerships(q.lineup,players).map(pair=>
            <span key={'pair'+pair.label} style={{display:'block',textAlign:'left',fontSize:13,padding:6,marginTop:4,borderRadius:6,background:pair.cost?'#fef3c7':'#dcfce7',color:pair.cost?'#78350f':'#14532d'}}>
              <strong>{pair.label} support</strong> · {pair.partner ? shortName(pair.partner)+' supports ' : 'Check support for '}{pair.learners.map(id=>shortName(id)).join(' & ')}
              {pair.learners.length>1?' · Consider splitting the pair':pair.partner && pair.cost?' · Cover':''}
            </span>)}
          {!ratingsPending && forwards.map(slot=>{
            const p = players.find(player=>player.id===q.lineup[slot])
            return p && !preferredStriker(p,slot) ? <strong key={slot} style={{display:'block',background:'#fef3c7',color:'#78350f',padding:6,borderRadius:6}}>Striker cover: {shortName(p.id)} · {quarterRoleLabel(p,slot)}</strong> : null
          })}
          <span style={{display:'block',marginTop:8,textAlign:'left',fontSize:14}}>Subs: {q.bench.length?q.bench.map(id=>token(i,id)):'None'}</span>
        </div>)}
      </div>
      <details open><summary>Rotation by player · Q1 to Q4</summary>
        <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left'}}><thead><tr><th>Player · min</th>{[1,2,3,4].map(n=><th key={n}>Q{n}</th>)}</tr></thead>
        <tbody>{players.map(p=><tr key={p.id}><th scope="row" style={{color:played(p.id)<2?"#fcd34d":"white"}}>{shortName(p.id)} · {played(p.id)*duration}</th>{plans.map((q,i)=><td key={i}>{journeyRole(Object.keys(q.lineup).find(slot=>q.lineup[slot]===p.id))}</td>)}</tr>)}</tbody></table></div>
      </details>
      <strong>Q{quarter + 1} · {stamp(quarter * duration)}–{stamp((quarter + 1) * duration)}</strong>
      {slots.map(slot => <label key={slot}>{slot === 'GK' ? 'Goalkeeper' : slot}<select style={control} aria-label={`Q${quarter + 1} ${slot}`} value={current.lineup[slot]} disabled={locked || slot === 'GK'} onChange={e => review(quarter,current.lineup[slot],e.target.value)}>{players.filter(p => slot === 'GK' ? p.id === keeper : p.id !== keeper).map(p => <option key={p.id} value={p.id}>{p.name} · {quarterRoleLabel(p, slot)}</option>)}</select></label>)}
      <strong>Bench · {current.bench.length}</strong><p style={{ margin: 0 }}>{current.bench.map(name).join(' · ') || 'No substitutes'}</p>
      {quarter > 0 && <p>Coming on: {Object.values(current.lineup).filter(id => plans[quarter - 1].bench.includes(id)).map(name).join(' · ') || 'None'}<br/>Coming off: {current.bench.filter(id => Object.values(plans[quarter - 1].lineup).includes(id)).map(name).join(' · ') || 'None'}</p>}
      <button style={control} disabled={(short.length>0 && !(locked && recovery)) || finished || running || (!locked && quarter !== 0) || (locked && (applied < 1 || quarter + 1 !== applied + 1))} onClick={() => {
        if (locked && recovery && (short.length || atRisk.length) && !window.confirm('Below half or at risk: '+Array.from(new Set([...short,...atRisk].map(p=>p.name))).join(', ')+'. Continue with the revised plan?')) return
        if (!window.confirm(locked ? `Apply Q${quarter + 1} to the paused live lineup? The clock will not jump or restart.` : 'Use Q1 as your starting lineup?')) return
        if (!onApply(current, quarter + 1)) { setMessage('The lineup could not be applied. Check the squad and pause the match first.'); return }
        setEdits({}); setApplied(quarter + 1); setMessage(locked ? `Q${quarter + 1} applied. Return to Live and resume when ready.` : 'Q1 copied to Lineup. Review it there, then kick off.')
      }}>{locked ? `Apply Q${quarter + 1} to paused match` : 'Use Q1 as starting lineup'}</button>
      <p style={{ color: '#cbd5e1', margin: 0 }}>Pause the clock in Live at each quarter break, then apply the next quarter here. No automatic substitutions. Planned minutes below are estimates; Live records actual time.</p>
      <h3 style={{ margin: 0 }}>Playing time</h3>
      {players.map(p => { const quarters = plans.flatMap((q, i) => Object.values(q.lineup).includes(p.id) ? [`Q${i + 1}`] : []); return <div key={p.id} style={{ borderTop: '1px solid #334155', paddingTop: 8 }}>{p.name} · <strong>{quarters.length * duration} min</strong><br/><small>{quarters.join(' · ') || 'No quarters'}{p.id === keeper ? ' · Fixed goalkeeper' : ''}</small></div> })}
      {warnings.length > 0 && <details><summary>Review {warnings.length} position / fairness notes</summary><ul>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
      <small>Saved on this device for this match. Changing the squad or formation requires rebuilding.</small>
    </>}
  </section>
}
