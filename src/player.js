import { active } from './admin.js';
import { attendTeam, check, checkScoreSubmission, checkScoreWindow, submitScore, timestamp } from './core.js';
import { fetchManaged, groupMarker, groupMembers, label, privateChannel } from './channels.js';
import { readScreenshot } from './images.js';
import { readResultFields, resultModal } from './result-ui.js';

function resultState(i, store, { key, matchId }) {
  const state = store.get(i.guildId);
  const event = active(state);
  check(event.key === key, 'This result form is from an older tournament. Use the button in your current group.');
  const input = { id: matchId, actor: i.user.id, channel: i.channelId };
  return { state, event, input };
}

export async function openResultForm(i, store, resultId) {
  const { state, input } = resultState(i, store, resultId);
  checkScoreWindow(state, input, Date.now());
  await i.showModal(resultModal(i.customId, resultId.matchId));
}

export async function submitResultForm(i, store, lock, resultId, readImage = readScreenshot) {
  const gid = i.guildId;
  const initial = resultState(i, store, resultId);
  checkScoreWindow(initial.state, initial.input, Date.now());
  const { place, elims, attachment } = readResultFields(i.fields);
  const lookup = { ...initial.input, place, elims };
  checkScoreSubmission(initial.state, lookup, Date.now());
  const screenshot = await readImage(attachment);
  return lock.run(gid, async () => {
    const { state, event } = resultState(i, store, resultId);
    const { group, round, team } = checkScoreSubmission(state, lookup, Date.now());
    await privateChannel(i.guild, group.channelId, groupMarker(event, round, group), event.staffRole, groupMembers(state, group));
    const proof = store.saveProof(gid, screenshot);
    let result;
    try { result = store.update(gid, s => submitScore(s, { ...lookup, proof }, Date.now())); }
    catch (error) { store.removeProof(gid, proof); throw error; }
    store.removeProof(gid, result.previous);
    return `Submitted for **${label(team.name)}** in \`${lookup.id}\`. Provisional score: **${result.points}** points, pending staff review.`;
  });
}

export async function deletePlayer(i, store) {
  check(i.options.getBoolean('confirm', true), 'Confirm data deletion. It also withdraws your registration.');
  const gid = i.guildId;
  const user = i.user.id;
  const state = store.get(gid);
  const t = attendTeam(state, user);
  const pendingOCR = state.rounds.some(r => r.matches.some(m => m.room?.uploader === user));
  if (!t && !pendingOCR) return 'No active tournament records for your account in this server.';
  const capt = t?.captain === user;
  const removal = capt ? t.members.map(m => m.id) : [user];
  const memberships = state.rounds.flatMap(r => r.groups.filter(g => g.channelId && !g.retired && g.teams.includes(t?.id))
    .map(g => ({ channel: g.channelId, marker: groupMarker(state.event, r, g) })));
  const removedProofs = store.update(gid, s => {
    if (t) {
      const item = s.teams.find(team => team.id === t.id);
      if (capt && !s.rounds.length) s.teams = s.teams.filter(team => team !== item);
      else if (capt) Object.assign(item, { captain: null, members: [], name: 'Withdrawn team', code: null });
      else item.members = item.members.filter(m => m.id !== user);
    }
    const proofs = [];
    for (const r of s.rounds) for (const m of r.matches) {
      if (m.room?.uploader === user) delete m.room;
      const score = m.scores[t?.id];
      if (score?.proof) { proofs.push(score.proof); delete score.proof; }
    }
    return proofs;
  });
  for (const proof of removedProofs) store.removeProof(gid, proof);
  let errors = 0;
  for (const entry of memberships) {
    try {
      const channel = await fetchManaged(i.guild, entry.channel, entry.marker);
      if (!channel) continue;
      for (const id of removal) if (channel.permissionOverwrites.cache.has(id)) {
        await channel.permissionOverwrites.delete(id, 'Tournament data deletion');
      }
    } catch { errors++; }
  }
  return `Your stored tournament data was removed. ${capt ? 'Your team was withdrawn. ' : ''}` +
    (errors ? 'Some Discord channel access updates failed. Please contact server staff to remove the leftover access.' :
      'Previously posted Discord messages are subject to the server’s controls and scheduled channel cleanup.');
}

export function eventStatus(state) {
  if (state.event?.resetting) return 'Tournament reset is in progress.';
  const event = active(state);
  const round = state.rounds.at(-1);
  return `**${label(event.name)}** · Registration: ${timestamp(event.open)} to ${timestamp(event.close)}.\n` +
    `Registered squads: ${state.teams.filter(t => t.captain).length}${event.cap ? ` / ${event.cap}` : ''}. ` +
    (round ? `Latest round: ${label(round.config.name)} (${round.status}).` : 'No rounds scheduled yet.');
}
