import { createHash } from 'node:crypto';
import { AttachmentBuilder } from 'discord.js';
import { DAY, MIN, RETENTION, draftRound, findMatch, standings, timestamp, UserError } from './core.js';
import { deleteManaged, groupMarker, groupMembers, label, openManaged, privateChannel, QUIET, staffMarker } from './channels.js';
import { resultRows } from './result-ui.js';

function nonce(...parts) { return createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 24); }
export function roomText(id, room, start) {
  return `**${id} · room details**\nRoom ID: \`${room.id}\`\nRoom password: \`${room.password}\`\nStart: ${timestamp(start)}`;
}

export function scheduleText(round, group) {
  const c = round.config;
  return [`**${label(round.config.name)} · Group ${group.no}**`, ...round.matches.filter(m => m.group === group.no)
    .sort((a, b) => a.game - b.game).map(m => `\`${m.id}\` · start ${timestamp(m.start)} · room details ${timestamp(m.release)}`),
  `Points by placement: ${c.placement.join(', ')} (0 after the listed places). ${c.elimPoints} per elimination. Tiebreak: ${c.tiebreak === 'wins' ? 'wins, then eliminations' : 'eliminations, then wins'}.` +
    (c.qualify ? ` Top ${c.qualify} ${c.qualifyMode === 'overall' ? 'overall' : 'per group'} qualify.` : '')].join('\n');
}

export function standingsText(state, round, group) {
  const qualified = new Set(round.qualified ?? []);
  return [`**${label(round.config.name)} · Group ${group.no} standings**`,
    ...standings(state, round, group).map((row, i) => `${i + 1}. ${label(row.team?.name ?? 'Withdrawn team')} — **${row.total}** pts · ${row.wins} wins · ${row.elims} elims${qualified.has(row.id) ? ' · Qualified' : ''}`)].join('\n');
}

export function scheduleCSV(state, round) {
  const date = t => new Date(t + 330 * MIN).toISOString().slice(0, 16).replace('T', ' ');
  const lines = round.matches.slice().sort((a, b) => a.start - b.start).map(m =>
    [m.id, m.group, m.game, date(m.start), date(m.release)].join(','));
  const names = new Map(state.teams.map(t => [t.id, t.name]));
  const cell = text => `"${(/^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
  const teamLines = round.groups.flatMap(g => g.teams.map((id, i) => `${g.no},${i + 1},${cell(names.get(id) ?? 'Withdrawn team')}`));
  return [new AttachmentBuilder(Buffer.from(['match_id,group,match_number,start_ist,release_ist', ...lines].join('\n') + '\n'),
    { name: `round-${round.no}-schedule.csv` }),
  new AttachmentBuilder(Buffer.from(['group,team_slot,team', ...teamLines].join('\n') + '\n'),
    { name: `round-${round.no}-groups.csv` })];
}

export async function deliverRoom({ store, guildId, matchId, send, clock = Date.now }) {
  const state = store.get(guildId);
  const { match } = findMatch(state, matchId);
  const now = clock();
  if (match.final || match.delivery || !match.room?.confirmed || now < match.release || now >= match.start) return false;
  // Persist before hitting Discord: no automatic retry of an ambiguous create-message response.
  const deliveryNonce = nonce(guildId, state.event.key, match.id, match.revision);
  store.update(guildId, draft => { findMatch(draft, matchId).match.delivery = 'uncertain'; });
  let message;
  try { message = await send({ id: match.id, room: match.room, start: match.start, nonce: deliveryNonce }); }
  catch { return false; }
  store.update(guildId, draft => {
    const updated = findMatch(draft, matchId).match;
    updated.delivery = 'sent';
    updated.messageId = message.id;
  });
  return true;
}

async function reportMissing(store, guild, state, matches) {
  if (!matches.length) return;
  const channel = await privateChannel(guild, state.event.staffChannel, staffMarker(state.event), state.event.staffRole);
  const lines = matches.map(m => `\`${m.id}\`: ${m.delivery === 'uncertain' ? 'delivery uncertain; verify the group channel before retrying' :
    m.start <= Date.now() ? 'start time passed; credentials were not confirmed/delivered' : 'waiting for room details or a private channel'}`);
  await channel.send({ content: `Room delivery needs staff attention:\n${lines.join('\n')}`, allowedMentions: QUIET });
  store.update(guild.id, draft => { for (const m of matches) findMatch(draft, m.id).match.alerted = true; });
}

export async function processGuild({ guild, store, clock = Date.now }) {
  let state = store.get(guild.id);
  if (!state.event) return;
  const now = clock();
  const { event } = state;
  const lastMatch = state.rounds.reduce((last, r) => r.matches.reduce((end, m) => Math.max(end, m.start), last), 0);
  const inactive = !event.finishedAt && Math.max(lastMatch, event.close, event.lastAdminActivity ?? 0) + 30 * DAY <= now;
  if (event.resetting || inactive || (event.finishedAt && event.finishedAt + RETENTION <= now)) {
    if (!event.resetting) store.update(guild.id, draft => { draft.event.resetting = true; });
    const live = await guild.channels.fetch();
    const tracked = [[event.staffChannel, staffMarker(event)], ...state.rounds.flatMap(r =>
      r.groups.filter(g => g.channelId && !g.retired).map(g => [g.channelId, groupMarker(event, r, g)]))];
    const managed = tracked.filter(([id, marker]) => live.get(id)?.topic === marker);
    for (const [id, marker] of managed.slice(0, 6)) await deleteManaged(guild, id, marker);
    if (managed.length <= 6) store.removeGuild(guild.id);
    return;
  }
  const next = state.rounds.length + 1;
  const last = state.rounds.at(-1);
  if (now >= event.close && next <= event.count && state.configs[next] && (!last || last.status === 'final')) {
    try { store.update(guild.id, draft => draftRound(draft, next, now)); }
    catch (error) { if (!(error instanceof UserError)) throw error; }
    state = store.get(guild.id);
  }

  const due = state.rounds.filter(r => r.status === 'published').flatMap(r => r.matches)
    .filter(m => !m.final && !m.delivery && m.room?.confirmed && now >= m.release && now < m.start)
    .sort((a, b) => a.release - b.release).slice(0, 12);
  // Deliver already provisioned rooms before opening future channels.
  for (const dueMatch of due) {
    const { round, group } = findMatch(state, dueMatch.id);
    if (!group.channelId) continue;
    let channel;
    try { channel = await privateChannel(guild, group.channelId, groupMarker(event, round, group),
      event.staffRole, groupMembers(state, group)); }
    catch (error) { if (!(error instanceof UserError) && ![50001, 50013].includes(Number(error.code))) throw error; continue; }
    await deliverRoom({ store, guildId: guild.id, matchId: dueMatch.id, clock, send: ({ room, id, start, nonce }) =>
      channel.send({ content: roomText(id, room, start),
        nonce, enforceNonce: true, allowedMentions: QUIET }) });
  }
  state = store.get(guild.id);
  const alerts = state.rounds.filter(r => r.status === 'published').flatMap(r => r.matches)
    .filter(m => !m.final && m.release <= now && !m.alerted && m.delivery !== 'sent' && m.start + DAY > now).slice(0, 10);
  if (alerts.length) {
    try { await reportMissing(store, guild, state, alerts); }
    catch (error) {
      if (!(error instanceof UserError) && ![50001, 50013].includes(Number(error.code))) throw error;
      // Stop repeated requests until staff resolve the underlying permissions; health remains visible to admins.
      store.update(guild.id, draft => { for (const m of alerts) findMatch(draft, m.id).match.alerted = true; });
    }
  }

  if (state.rounds.some(r => r.matches.some(m => m.start <= now && m.room))) {
    store.update(guild.id, draft => {
      for (const r of draft.rounds) for (const m of r.matches) if (m.start <= now) delete m.room;
    });
  }

  const archived = state.rounds.filter(r => r.status === 'final' && !r.archived && r.finalizedAt + RETENTION <= now);
  if (archived.length) {
    const round = archived[0];
    const group = round.groups.find(g => g.channelId && !g.retired);
    if (group) {
      await deleteManaged(guild, group.channelId, groupMarker(event, round, group));
      store.update(guild.id, draft => { draft.rounds.find(r => r.no === round.no).groups.find(g => g.no === group.no).retired = true; });
    } else {
      const index = state.rounds.findIndex(r => r.no === round.no);
      const proofKeys = round.matches.flatMap(m => Object.values(m.scores).map(s => s.proof).filter(Boolean));
      store.update(guild.id, draft => {
        draft.rounds[index].archived = true;
        for (const m of draft.rounds[index].matches) for (const s of Object.values(m.scores)) delete s.proof;
      });
      for (const key of proofKeys) store.removeProof(guild.id, key);
    }
  }

  state = store.get(guild.id);
  const candidates = [];
  for (const r of state.rounds.filter(r => r.status === 'published')) {
    const opening = new Set(r.matches.filter(m => m.release <= now + 12 * 60 * MIN).map(m => m.group));
    for (const g of r.groups) if (!g.channelId && opening.has(g.no)) candidates.push([r, g]);
  }
  if (candidates.length) {
    const channels = await guild.channels.fetch();
    for (const [round, group] of candidates.slice(0, 4)) {
      const channel = await openManaged(guild, channels, `r${round.no}-group-${group.no}`, groupMarker(event, round, group),
        event.staffRole, groupMembers(state, group));
      store.update(guild.id, draft => { draft.rounds.find(r => r.no === round.no).groups.find(g => g.no === group.no).channelId = channel.id; });
    }
  }

  state = store.get(guild.id);
  const notices = [];
  for (const round of state.rounds) for (const group of round.groups) {
    if (!group.channelId || group.retired || round.status === 'draft') continue;
    const moved = round.matches.filter(m => m.group === group.no && m.notice);
    if (round.status === 'final' && !group.reported) notices.push({ round, group, kind: 'report', moved });
    else if (round.status === 'published' && (!group.announced || moved.length)) notices.push({ round, group, kind: 'schedule', moved });
  }
  for (const { round, group, kind, moved } of notices.slice(0, 4)) {
    // Mark ambiguous announcements so a restart does not flood channels.
    let channel;
    try { channel = await privateChannel(guild, group.channelId, groupMarker(event, round, group), event.staffRole, groupMembers(state, group)); }
    catch (error) {
      if (!(error instanceof UserError) && ![50001, 50013].includes(Number(error.code))) throw error;
    }
    store.update(guild.id, draft => {
      const r = draft.rounds.find(r => r.no === round.no);
      const g = r.groups.find(g => g.no === group.no);
      if (kind === 'report') g.reported = true;
      else g.announced = true;
      for (const m of moved) findMatch(draft, m.id).match.notice = false;
    });
    if (!channel) continue;
    const captains = state.teams.filter(t => t.captain && group.teams.includes(t.id) &&
      (kind !== 'report' || round.qualified.includes(t.id))).map(t => t.captain);
    const message = kind === 'report' ? standingsText(state, round, group) : scheduleText(round, group);
    const heading = kind === 'report' ? 'Qualifying captains: ' : 'Schedule update for captains: ';
    const mention = captains.length ? `\n${heading}${captains.map(id => `<@${id}>`).join(' ')}` : '';
    for (const part of splitLines(message)) await channel.send({ content: part, allowedMentions: QUIET });
    if (mention) await channel.send({ content: mention.trim(), allowedMentions: { parse: [], users: captains } });
  }

  // Panels are separate from schedule announcements, including for already-published rounds.
  state = store.get(guild.id);
  const panels = [];
  for (const round of state.rounds.filter(r => r.status === 'published')) {
    const byGroup = new Map();
    for (const match of round.matches) {
      if (!byGroup.has(match.group)) byGroup.set(match.group, []);
      byGroup.get(match.group).push(match);
    }
    for (const group of round.groups) if (group.channelId && !group.retired && !group.resultPanel && byGroup.has(group.no)) {
      panels.push({ round, group, matches: byGroup.get(group.no) });
    }
  }
  for (const { round, group, matches } of panels.slice(0, 4)) {
    let channel;
    try {
      channel = await privateChannel(guild, group.channelId, groupMarker(event, round, group), event.staffRole, groupMembers(state, group));
    } catch (error) {
      if (error instanceof UserError || [50001, 50013].includes(Number(error.code))) continue;
      throw error;
    }
    const message = await channel.send({
      content: '**Captain result submissions**\nAfter your match, use its button to send the position, total finishes, and one result screenshot.',
      components: resultRows(event.key, matches), allowedMentions: QUIET,
      nonce: nonce(guild.id, event.key, round.no, group.no, 'result-panel'), enforceNonce: true,
    });
    store.update(guild.id, draft => {
      draft.rounds.find(r => r.no === round.no).groups.find(g => g.no === group.no).resultPanel = message.id;
    });
  }
}

export function splitLines(text) {
  const chunks = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current && current.length + line.length + 1 > 1850) { chunks.push(current); current = ''; }
    current += `${current ? '\n' : ''}${line.slice(0, 1850)}`;
  }
  if (current) chunks.push(current);
  return chunks;
}
