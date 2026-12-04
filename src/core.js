import { randomBytes } from 'node:crypto';

export const MIN = 60_000;
export const DAY = 1440 * MIN;
export const RETENTION = 7 * DAY;
const IST = 330 * MIN;

export class UserError extends Error {}
export function check(condition, message) {
  if (!condition) throw new UserError(message);
}

export function parseIst(input) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(input.trim());
  check(parts, 'Use YYYY-MM-DD HH:MM in IST (24-hour time).');
  const [, y, m, d, h, min] = parts.map(Number);
  const time = new Date(Date.UTC(y, m - 1, d, h, min));
  check(y >= 2020 && y <= 2099 && time.getUTCFullYear() === y && time.getUTCMonth() === m - 1 &&
    time.getUTCDate() === d && time.getUTCHours() === h && time.getUTCMinutes() === min,
  'That date or time does not exist. Use YYYY-MM-DD HH:MM IST.');
  return time.getTime() - IST;
}

export function istDay(time) {
  return new Date(time + IST).toISOString().slice(0, 10);
}

export function timestamp(time) {
  return `<t:${Math.floor(time / 1000)}:f>`;
}

export function openRegistration(state, now) {
  check(state.event && !state.rounds.length && now >= state.event.open && now < state.event.close,
    'Registration is not open.');
  return state.event;
}

export function findRoster(state, name) {
  return state.teams.find(t => t.captain && t.name.toLowerCase() === name.trim().toLowerCase());
}

export function saveRoster(state, { name, members, consent }, now) {
  const settings = openRegistration(state, now);
  check(consent, 'Confirm that everyone on the roster agreed to enter and share their data.');
  name = name.trim();
  check(name.length >= 2, 'Use a team name of at least two characters.');
  const existing = findRoster(state, name);
  check(existing || !settings.cap || state.teams.length < settings.cap, 'The team registration cap has been reached.');
  check(members.length >= 1 && members.length <= settings.squadMax, `This tournament allows up to ${settings.squadMax} players per squad.`);
  const discord = new Set(members.map(m => m.id));
  const playerIds = members.map(m => m.bgmi).filter(Boolean);
  const bgmi = new Set(playerIds);
  check(playerIds.every(id => /^\d{5,20}$/.test(id)), 'BGMI player IDs must be 5 to 20 digits.');
  check(discord.size === members.length && bgmi.size === playerIds.length, 'The roster contains a duplicate Discord account or BGMI player ID.');
  check(!state.teams.some(t => t !== existing && t.members.some(m => discord.has(m.id) || (m.bgmi && bgmi.has(m.bgmi)))),
    'A Discord account or BGMI player ID is already on another team in this tournament.');
  const team = { id: existing?.id ?? randomBytes(8).toString('hex'), name, captain: members[0].id, members };
  if (existing) state.teams[state.teams.indexOf(existing)] = team;
  else state.teams.push(team);
  return team;
}

export function attendTeam(state, player) {
  return state.teams.find(t => t.members.some(m => m.id === player));
}

export function buildSchedule(groups, config) {
  const { first, daily, gap, games, recovery, lead } = config;
  const sequence = groups.map(g => ({ group: g.no, remaining: games, last: -Infinity }));
  const matches = [];
  let left = groups.length * games;
  for (let day = 0; left; day++) {
    check(day < 3660, 'The schedule would span over ten years. Adjust the round settings.');
    const startOfDay = first + day * DAY;
    for (let slot = 0; slot < daily && left; slot++) {
      const start = startOfDay + slot * gap * MIN;
      // Prefer finishing groups already started, then rotate by oldest previous start.
      let next;
      for (const item of sequence) {
        if (!item.remaining || start - item.last < recovery * MIN) continue;
        if (!next || (next.last === -Infinity && item.last !== -Infinity) ||
          (item.last !== -Infinity && item.last < next.last)) next = item;
      }
      if (!next) continue;
      const game = games - next.remaining + 1;
      matches.push({ id: `r${config.no}-g${next.group}-m${game}`, group: next.group, game,
        start, release: start - lead * MIN, scores: {}, revision: 0 });
      next.last = start;
      next.remaining--;
      left--;
    }
  }
  validateSchedule(matches, config);
  return matches;
}

export function validateSchedule(matches, config) {
  const days = new Map();
  const starts = new Map();
  let last = null;
  for (const match of [...matches].sort((a, b) => a.start - b.start)) {
    check(match.release < match.start, 'Room details must release before the match starts.');
    check(last === null || match.start - last >= config.gap * MIN,
      'Two starts are closer than the round’s room-maker gap.');
    const count = (days.get(istDay(match.start)) ?? 0) + 1;
    check(count <= config.daily, 'That date would exceed the round’s daily match cap.');
    const prior = starts.get(match.group);
    check((prior ? match.game === prior.game + 1 && match.start - prior.start >= config.recovery * MIN
      : match.game === 1), 'Keep each group’s matches in order and leave its minimum recovery gap.');
    last = match.start;
    days.set(istDay(match.start), count);
    starts.set(match.group, match);
  }
}

export function draftRound(state, no, now) {
  const config = state.configs[no];
  check(config, `Configure round ${no} first.`);
  const existing = state.rounds.find(r => r.no === no);
  check(!existing || existing.status === 'draft', 'This round already went live.');
  check(now >= state.event.close, 'Wait until registration closes to create groups.');
  const prior = state.rounds.find(r => r.no === no - 1);
  check(no === 1 || prior?.status === 'final', 'Finalize the previous round first.');
  const previousEntrants = no === 1 ? null : new Set(prior.qualified);
  const entrants = state.teams.filter(t => t.captain && t.members.length >= state.event.squadMin &&
    (!previousEntrants || previousEntrants.has(t.id)));
  check(entrants.length, 'No eligible teams have complete, active rosters.');
  const groupCount = Math.ceil(entrants.length / config.groupMax);
  check(groupCount <= 400, 'This deployment supports up to 400 groups per round. Increase group size or split the event across servers.');
  const groups = Array.from({ length: groupCount }, (_, i) => ({ no: i + 1, teams: [] }));
  entrants.forEach((team, i) => groups[i % groupCount].teams.push(team.id));
  let first = config.first;
  const earliest = Math.max(now + MIN, (prior?.finalizedAt ?? 0) + MIN);
  if (first - config.lead * MIN < earliest) {
    first += Math.ceil((earliest - first + config.lead * MIN) / DAY) * DAY;
  }
  const round = { no, config, groups, status: 'draft', matches: buildSchedule(groups, { ...config, first }) };
  if (existing) state.rounds[state.rounds.indexOf(existing)] = round;
  else state.rounds.push(round);
  return round;
}

export function findMatch(state, id) {
  const round = state.rounds.find(r => r.no === Number(/^r(\d+)-g\d+-m\d+$/.exec(id)?.[1]));
  const match = round?.matches.find(m => m.id === id);
  check(match, 'Match not found in this server. Use the ID shown in the group schedule.');
  const group = round.groups.find(g => g.no === match.group);
  return { round, group, match };
}

export function scorePoints(config, score) {
  return (config.placement[score.place - 1] ?? 0) + score.elims * config.elimPoints - score.penalty;
}

export function checkScoreWindow(state, { id, actor, channel }, now) {
  const { round, match, group } = findMatch(state, id);
  const team = state.teams.find(t => t.captain === actor && group.teams.includes(t.id));
  check(team && group.channelId === channel, 'Only the registered captain can submit from their own group channel.');
  check(round.status === 'published' && now >= match.start && !match.final, 'This match is not accepting submissions.');
  const old = match.scores[team.id];
  check(!old?.reviewed, 'Staff have already reviewed this submission. Ask them to correct it.');
  return { match, team, round, group, old };
}

export function checkScoreSubmission(state, input, now) {
  const result = checkScoreWindow(state, input, now);
  check(input.place > 0 && input.place <= result.group.teams.length, 'Placement must be within the number of teams in this group.');
  return result;
}

export function submitScore(state, input, now) {
  const { place, elims, proof } = input;
  const { match, team, round, old } = checkScoreSubmission(state, input, now);
  match.scores[team.id] = { place, elims, penalty: 0, proof };
  return { previous: old?.proof, points: scorePoints(round.config, match.scores[team.id]) };
}

export function finalizeMatch(match, group, state, allowMissing) {
  const active = group.teams.filter(id => state.teams.some(t => t.id === id && t.captain));
  const missing = active.filter(id => !match.scores[id]);
  check(!missing.length || allowMissing, `${missing.length} active team(s) have no submission. Review or explicitly mark missing teams as DNP.`);
  const scores = group.teams.map(id => match.scores[id]).filter(s => s?.place);
  check(new Set(scores.map(s => s.place)).size === scores.length, 'Two teams have the same placement. Correct scores before finalizing.');
  for (const id of group.teams) match.scores[id] ??= { place: 0, elims: 0, penalty: 0 };
  match.final = true;
}

export function standings(state, round, group) {
  const teams = new Map(state.teams.map(t => [t.id, t]));
  const rows = new Map((group ? group.teams : round.groups.flatMap(g => g.teams)).map(id =>
    [id, { id, team: teams.get(id), total: 0, wins: 0, elims: 0, played: false }]));
  for (const match of round.matches) {
    if (!match.final || (group && match.group !== group.no)) continue;
    for (const [id, score] of Object.entries(match.scores)) {
      const row = rows.get(id);
      if (!row) continue;
      row.total += scorePoints(round.config, score);
      row.wins += Number(score.place === 1);
      row.elims += score.elims;
      row.played ||= score.place > 0;
    }
  }
  const { tiebreak = 'wins' } = round.config;
  return [...rows.values()].sort((a, b) => b.total - a.total || (tiebreak === 'wins'
    ? b.wins - a.wins || b.elims - a.elims : b.elims - a.elims || b.wins - a.wins) ||
    a.id.localeCompare(b.id));
}

export function selectQualifiers(state, round) {
  if (!round.config.qualify) return [];
  const select = group => standings(state, round, group).filter(row => row.played && row.team?.captain &&
    row.team.members.length >= state.event.squadMin).slice(0, round.config.qualify).map(row => row.id);
  return round.config.qualifyMode === 'overall' ? select(null) : round.groups.flatMap(select);
}
