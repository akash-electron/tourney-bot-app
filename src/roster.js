import { check, findRoster, openRegistration, saveRoster } from './core.js';
import { label } from './channels.js';
import { ensureStaff } from './staff.js';

export async function rosterCommand(i, store, sub) {
  const state = store.get(i.guildId);
  await ensureStaff(i, state);
  const o = i.options;
  if (sub === 'view') {
    const name = o.getString('name');
    const captain = o.getUser('captain');
    check(Boolean(name?.trim()) !== Boolean(captain), 'Choose either the registered team name or its captain.');
    const team = captain ? state.teams.find(t => t.captain === captain.id) : findRoster(state, name);
    check(team, 'Team not found. Check the registered name or captain.');
    return [`**${label(team.name)}**`, ...team.members.map(m =>
      `${m.id === team.captain ? 'Captain' : 'Player'}: <@${m.id}>${m.bgmi ? ` · BGMI ID: \`${m.bgmi}\`` : ''}`)].join('\n');
  }
  const name = o.getString('name', true);
  const team = findRoster(state, name);
  const now = Date.now();
  if (sub === 'remove') {
    openRegistration(state, now);
    check(team && o.getBoolean('confirm', true), 'Choose a registered team and confirm removal.');
    store.update(i.guildId, draft => { draft.teams = draft.teams.filter(t => t.id !== team.id); });
    return `Removed **${label(team.name)}** from registration.`;
  }
  check(sub === 'save', 'Unknown roster command.');
  check(o.getUser('captain'), 'Choose the registered captain.');
  const slots = ['captain', 'player_2', 'player_3', 'player_4', 'player_5', 'player_6'];
  const users = slots.flatMap(slot => {
    const user = o.getUser(slot);
    if (!user) return [];
    check(!user.bot && o.getMember(slot), 'Select players who are members of this server, not bots.');
    return [user];
  });
  const raw = o.getString('bgmi_ids');
  const ids = raw === null ? null : raw.split(',').map(id => id.trim());
  check(ids === null || (ids.length === users.length && ids.every(Boolean)),
    'Enter one BGMI ID per selected player, starting with the captain, or leave the field blank.');
  const prior = new Map(team?.members.map(m => [m.id, m.bgmi]));
  const members = users.map(({ id }, n) => ({ id, bgmi: ids ? ids[n] : prior.get(id) ?? null }));
  const saved = store.update(i.guildId, draft => saveRoster(draft, { name, members, consent: o.getBoolean('consent', true) }, now));
  return `Saved **${label(saved.name)}** with ${saved.members.length} player(s). <@${saved.captain}> can submit results when the group is playing.`;
}
