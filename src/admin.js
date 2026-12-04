import { randomBytes } from 'node:crypto';
import { PermissionFlagsBits } from 'discord.js';
import { check, draftRound, findMatch, MIN, parseIst, selectQualifiers, timestamp, UserError, validateSchedule } from './core.js';
import { label, openManaged, staffMarker } from './channels.js';
import { REQUIRED_PERMISSIONS } from './installation.js';
import { scheduleCSV } from './worker.js';

export function adminOnly(i) {
  check(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild), 'You need the Manage Server permission.');
}

export function active(state) {
  check(state.event && !state.event.resetting, 'No active tournament. An admin can run `/egt setup`.');
  return state.event;
}

function placementScores(text) {
  const values = text.split(',').map(x => x.trim());
  check(values.length <= 25 && values.every(x => /^\d{1,3}$/.test(x)), 'Enter up to 25 whole placement scores, comma-separated.');
  return values.map(Number);
}

function validateQualifiers(config, lastRound) {
  check((config.no === lastRound) === (config.qualify === 0), 'Set qualifiers to 0 only for the final round.');
  check(config.qualifyMode === 'overall' || config.qualify <= config.groupMax, 'Per-group qualifiers cannot exceed the group size.');
}

export async function setup(i, store) {
  adminOnly(i);
  const o = i.options;
  const g = i.guild;
  check(g.members.me?.permissions.has(REQUIRED_PERMISSIONS), 'Missing bot permissions. Reinstall using `/egt invite` or update its role.');
  const old = store.get(g.id);
  const prev = old.event;
  check(!prev || (!prev.resetting && Date.now() < prev.close && !old.rounds.length), 'Setup is locked after registration closes.');
  const role = o.getRole('staff_role', true);
  check(role.id !== g.id && !role.managed, 'Use a dedicated server role, not @everyone or an integration role.');
  check(!prev || prev.staffRole === role.id, 'The staff role is locked after setup. Manage its membership in Discord.');
  const event = { key: prev?.key ?? randomBytes(7).toString('hex'), staffRole: role.id,
    name: o.getString('name', true).trim(), open: parseIst(o.getString('opens', true)),
    close: parseIst(o.getString('closes', true)), count: o.getInteger('rounds', true),
    cap: o.getInteger('cap') ?? prev?.cap ?? 0, squadMin: o.getInteger('squad_min') ?? prev?.squadMin ?? 4,
    squadMax: o.getInteger('squad_max') ?? prev?.squadMax ?? 4, lastAdminActivity: Date.now() };
  check(event.name && event.close > Math.max(event.open, Date.now()), 'Registration closing must be in the future and after opening.');
  check(event.squadMin <= event.squadMax && old.teams.every(t => t.members.length <= event.squadMax),
    'Check the squad size range and existing registrations.');
  check(!event.cap || old.teams.length <= event.cap, 'The cap cannot be lower than your current registrations.');
  check(!Object.keys(old.configs).some(n => Number(n) > event.count), 'Round count cannot be lower than an already configured round.');
  const provisional = { ...event, staffChannel: prev?.staffChannel };
  // Save the marker before making a channel, so setup can recover after a restart.
  store.update(g.id, state => { state.event = provisional; });
  const channel = await openManaged(g, await g.channels.fetch(), 'send-idpass', staffMarker(event), role.id);
  store.update(g.id, state => { state.event.staffChannel = channel.id; });
  return `**${label(event.name)}** · Registration: ${timestamp(event.open)} to ${timestamp(event.close)}. ` +
    `Configure each round with \`/egt round configure\`. Room and scoring tools: <#${channel.id}> (staff role only).`;
}

export function roundCommand(i, store, sub, now = Date.now()) {
  adminOnly(i);
  const gid = i.guildId;
  const o = i.options;
  const state = store.get(gid);
  const event = active(state);
  const no = o.getInteger('number');
  if (sub !== 'move') check(no >= 1 && no <= event.count, 'Round number is outside this tournament.');
  const round = state.rounds.find(r => r.no === no);
  if (sub === 'preview') {
    check(round, 'No schedule yet. Use `/egt round draft` after registration or the previous round closes.');
    return { content: `Round ${no} (${round.status}): ${round.groups.length} groups, ${round.matches.length} matches. Times in the export are IST.`,
      files: scheduleCSV(state, round) };
  }
  return store.update(gid, s => {
    s.event.lastAdminActivity = now;
    const r = s.rounds.find(item => item.no === no);
    if (sub === 'configure') {
      check(!r || r.status === 'draft', 'Use `/egt round move` for a future match time or `/egt round scoring` before the first match.');
      const qualifier = o.getInteger('qualifiers', true);
      const placement = placementScores(o.getString('placement_points') ?? '10,6,5,4,3,2,1,1');
      const raw = o.getString('first', true);
      const first = parseIst(raw);
      const startMinute = Number(raw.slice(11, 13)) * 60 + Number(raw.slice(14, 16));
      const c = { no, first, name: o.getString('name', true).trim(), placement,
        groupMax: o.getInteger('group_size', true), games: o.getInteger('games', true), daily: o.getInteger('daily', true),
        gap: o.getInteger('gap', true), lead: o.getInteger('lead', true), qualify: qualifier,
        recovery: o.getInteger('recovery') ?? 45, qualifyMode: o.getString('qualify_by') ?? 'group',
        elimPoints: o.getInteger('elim_points') ?? 1, tiebreak: o.getString('tiebreak') ?? 'wins' };
      check(c.name, 'Give the round a name.');
      check(startMinute + (c.daily - 1) * c.gap < 1440 && c.daily * c.gap <= 1440,
        'Those daily slots would cross midnight or overlap the next day. Lower the daily cap or gap, or start earlier.');
      check(c.daily === 1 || c.lead < c.gap, 'With one room maker, room release lead must be shorter than the gap so there is time to create the next lobby.');
      validateQualifiers(c, event.count);
      s.configs[no] = c;
      if (r) draftRound(s, no, now);
      return `Round ${no} saved.${r ? ' Draft rebuilt. Preview it again before publishing.' : ' A draft is generated when teams are ready.'}`;
    }
    if (sub === 'scoring') {
      const old = s.configs[no];
      check(old && (!r || r.status === 'draft' || (r.status === 'published' && r.matches.every(m => m.start > now))),
        'Configure the round first. Scoring locks when its first match starts.');
      const points = o.getString('placement_points');
      const updated = { ...old, placement: points === null ? old.placement : placementScores(points),
        elimPoints: o.getInteger('elim_points') ?? old.elimPoints, tiebreak: o.getString('tiebreak') ?? old.tiebreak,
        qualify: o.getInteger('qualifiers') ?? old.qualify, qualifyMode: o.getString('qualify_by') ?? old.qualifyMode };
      validateQualifiers(updated, event.count);
      s.configs[no] = updated;
      if (r) {
        r.config = updated;
        if (r.status === 'published') for (const group of r.groups) group.announced = false;
      }
      return 'Scoring and qualification rules updated. Match times and group assignments are unchanged.';
    }
    if (sub === 'draft') {
      const draft = draftRound(s, no, now);
      return `Draft: ${draft.groups.length} groups, ${draft.matches.length} matches. Run \`/egt round preview\` before publishing.`;
    }
    if (sub === 'move') {
      const { round: affected, match } = findMatch(s, o.getString('match', true));
      check(affected.status !== 'final' && !match.final && (affected.status === 'draft' || now < match.start),
        'Only draft or future published matches can be moved.');
      check(match.delivery !== 'uncertain', 'Verify uncertain room delivery before moving this match.');
      const start = parseIst(o.getString('start', true));
      const override = o.getString('release');
      const lead = affected.config.lead * MIN;
      const release = override ? parseIst(override) : start - lead;
      check(start > now && (match.delivery === 'sent' || release > now), 'Choose a start and room release in the future.');
      check(release < start, 'Release time must be before the match starts.');
      match.start = start;
      match.release = release;
      match.revision++;
      match.notice = affected.status === 'published';
      match.alerted = false;
      validateSchedule(affected.matches, affected.config);
      if (match.delivery !== 'sent') {
        const previous = affected.matches.filter(m => m.start < start).sort((a, b) => b.start - a.start)[0];
        const next = affected.matches.filter(m => m.start > start).sort((a, b) => a.start - b.start)[0];
        check((!previous || previous.start < release) && (!next || start < next.release),
          'With one room maker, each room’s release must be after the previous start. Adjust the release or move a different slot first.');
      }
      return `\`${match.id}\` moved to ${timestamp(start)}. ${match.delivery === 'sent' ? 'The existing room post will not be repeated; verify the room is still valid.' : `Release: ${timestamp(release)}.`}`;
    }
    check(r, 'No schedule yet. Create the round draft first.');
    if (sub === 'swap') {
      check(r.status === 'draft', 'Teams can only be swapped before publishing.');
      const a = r.groups.find(g => g.no === o.getInteger('group_a', true));
      const b = r.groups.find(g => g.no === o.getInteger('group_b', true));
      const sa = o.getInteger('slot_a', true) - 1;
      const sb = o.getInteger('slot_b', true) - 1;
      check(a?.teams[sa] && b?.teams[sb], 'Team slot not found. Use the group CSV from `/egt round preview`.');
      [a.teams[sa], b.teams[sb]] = [b.teams[sb], a.teams[sa]];
      return 'Teams swapped. The match times are unchanged.';
    }
    if (sub === 'publish') {
      check(r.status === 'draft', 'Only a draft can be published.');
      check(r.matches.every(m => m.release > now), 'A room release is in the past. Rebuild the draft or move the affected slots.');
      check(event.staffChannel, 'Finish setting up the staff channel.');
      check(r.groups.every(g => g.teams.every(id => s.teams.some(t => t.id === id && t.captain && t.members.length >= event.squadMin))),
        'A roster changed after groups were created. Rebuild the draft.');
      r.status = 'published';
      return `Round ${no} published. Each private group channel opens near its first match and receives the schedule and captain submission buttons.`;
    }
    if (sub === 'finalize') {
      check(r.status === 'published' && r.matches.every(m => m.final), 'Finalize all individual matches first.');
      r.status = 'final';
      r.finalizedAt = now;
      r.qualified = selectQualifiers(s, r);
      for (const group of r.groups) group.reported = false;
      if (no === event.count) s.event.finishedAt = now;
      let next = '';
      if (no < event.count) {
        try { draftRound(s, no + 1, now); next = ' Next-round draft is ready to preview.'; }
        catch (error) { if (!(error instanceof UserError)) throw error; next = ` Next-round draft not created: ${error.message}`; }
      }
      return `Round ${no} finalized. ${r.qualified.length} teams qualified. Group standings are queued.${next}`;
    }
    if (sub === 'reopen') {
      check(o.getBoolean('confirm', true) && r.status === 'final' && !r.archived && !r.groups.some(g => g.retired),
        'Confirm reopening a finalized round that’s still within its dispute window.');
      const next = s.rounds.find(item => item.no === no + 1);
      check(!next || next.status === 'draft', 'The next round is already published. Pause and resolve this correction with staff.');
      if (next) s.rounds = s.rounds.filter(item => item !== next);
      r.status = 'published';
      delete r.finalizedAt;
      delete r.qualified;
      delete s.event.finishedAt;
      (r.audit ??= []).push({ action: 'reopened after finalization', time: now });
      return 'Round reopened and the next-round draft invalidated. Use `/egt staff reopen-match` to correct a match, then finalize again.';
    }
    throw new UserError('Unknown round command.');
  });
}
