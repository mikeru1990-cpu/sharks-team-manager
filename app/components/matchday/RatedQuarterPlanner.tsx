"use client"

import { useEffect, useState, type ComponentProps } from 'react'
import { supabase } from '../../lib/supabase'
import { ratingsForSlots, type PositionRatings } from '../../lib/quarterPlanner'
import { useTeamAccess } from '../system/TeamAccessProvider'
import QuarterPlanner from './QuarterPlanner'

type RatedProfile = PositionRatings & { player_id: string; players: { first_name: string; last_name: string } | null }
function fullName(value: string) { return value.trim().toLowerCase().replace(/\s+/g, ' ') }
function findProfile(player: {id:string; cloudId?:string; name:string}, rows: RatedProfile[]) {
  const exact = rows.find(r => r.player_id === (player.cloudId ?? player.id))
  if (exact || player.cloudId) return exact
  const matches = rows.filter(r => r.players && fullName(r.players.first_name + ' ' + r.players.last_name) === fullName(player.name))
  return matches.length === 1 ? matches[0] : undefined
}
type Props = Omit<ComponentProps<typeof QuarterPlanner>, 'players'> & {
  layout: { key: string; x: number }[]
  players: (ComponentProps<typeof QuarterPlanner>['players'][number] & { cloudId?: string })[]
}
export default function RatedQuarterPlanner(props: Props) {
  const { activeTeam } = useTeamAccess()
  const teamId = activeTeam?.canManage ? activeTeam.teamId : ''
  const [result, setResult] = useState<{ team: string; rows: RatedProfile[]; error: string } | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    if (!teamId) return
    supabase.from('player_position_profiles').select('player_id,goalkeeper,defence,centre_mid,wide,striker,players(first_name,last_name)').eq('team_id', teamId)
      .then(({ data, error }) => {
        if (active) setResult({ team: teamId, rows: error ? [] : (data ?? []) as unknown as RatedProfile[], error: error ? 'Saved ratings could not be loaded. Retry before building a new plan.' : '' })
      }, () => { if (active) setResult({ team: teamId, rows: [], error: 'Saved ratings could not be loaded. Retry before building a new plan.' }) })
    return () => { active = false }
  }, [teamId, retry])
  const current = result?.team === teamId ? result : null
  const players = props.players.map(player => {
    const profile = current ? findProfile(player, current.rows) : undefined
    return { ...player, profile, slotRatings: profile ? ratingsForSlots(profile, props.layout) : undefined }
  })
  const count = players.filter(p => p.profile && [p.profile.goalkeeper,p.profile.defence,p.profile.centre_mid,p.profile.wide,p.profile.striker].some(n => typeof n === 'number')).length
  return <>
    <p role="status">{!teamId ? 'No coach cloud connection. Using preferred roles only.' : !current ? 'Loading saved coach ratings…' : current.error || `Saved coach ratings loaded for ${count}/${players.length} selected players. Rebuild to use updated ratings; existing plans stay unchanged.`}</p>
    {current?.error && <button onClick={() => { setResult(null); setRetry(n => n + 1) }}>Retry ratings</button>}
    {current && !current.error && players.length > 0 && <details><summary style={{padding:'12px 0',cursor:'pointer'}}>Position strengths · {count}/{players.length} rated</summary>
      {players.map(p => <p key={p.id}><strong>{p.name}</strong><br/>{p.profile ? (['goalkeeper','defence','centre_mid','wide','striker'] as const).map((role,i) => ['GK','Defence','Centre mid','Wide','Striker'][i] + ': ' + (p.profile?.[role] ?? '–')).join(' · ') : 'No linked ratings'}</p>)}
      <small>Scores out of 5. A dash means not rated.</small></details>}
    <QuarterPlanner {...props} players={players} ratingsPending={Boolean(teamId && (!current || current.error))} />
  </>
}
