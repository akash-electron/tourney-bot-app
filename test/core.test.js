import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ApplicationCommandOptionType, PermissionFlagsBits as P } from 'discord.js';
import { buildSchedule, checkScoreSubmission, DAY, finalizeMatch, istDay, MIN, parseIst, saveRoster, validateSchedule } from '../src/core.js';
import { commands } from '../src/commands.js';
import { configuration, inviteLink, registrationConfiguration } from '../src/installation.js';
import { parseRoom, readScreenshot } from '../src/images.js';
import { GuildLock, Store } from '../src/store.js';
import { deliverRoom } from '../src/worker.js';

const CONFIG = { no: 1, first: parseIst('2026-12-03 18:00'), daily: 20, gap: 10, games: 1, recovery: 45, lead: 5 };
const GUILD = '100000000000000001';
const OTHER = '100000000000000002';
const KEY = '5c'.repeat(32);

function disk(t) {
  const path = mkdtempSync(join(tmpdir(), 'bgmi-tourney-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('300 groups fit 20 matches per day over 15 days, with the correct last start and release', () => {
  const matches = buildSchedule(Array.from({ length: 300 }, (_, i) => ({ no: i + 1 })), CONFIG);
  assert.equal(matches.length, 300);
  const perDay = new Map();
  for (const m of matches) perDay.set(istDay(m.start), (perDay.get(istDay(m.start)) ?? 0) + 1);
  assert.equal(perDay.size, 15);
  assert.ok([...perDay.values()].every(n => n === 20));
  assert.equal(matches[19].start, parseIst('2026-12-03 21:10'));
  assert.equal(matches[299].start, parseIst('2026-12-17 21:10'));
  assert.equal(matches[299].release, parseIst('2026-12-17 21:05'));
});

test('repeat matches respect group rest time and manual overrides cannot overlap', () => {
  const config = { ...CONFIG, games: 2 };
  const matches = buildSchedule([{ no: 1 }, { no: 2 }], config);
  const first = matches.find(m => m.id === 'r1-g1-m1');
  const second = matches.find(m => m.id === 'r1-g1-m2');
  assert.ok(second.start - first.start >= 45 * MIN);
  second.start = first.start + 20 * MIN;
  second.release = second.start - 5 * MIN;
  assert.throws(() => validateSchedule(matches, config), /minimum recovery gap/);
  assert.throws(() => parseIst('2026-02-30 18:00'), /does not exist/);
  assert.equal(parseIst('2026-12-03 00:01'), Date.parse('2026-12-02T18:31:00Z'));
});

test('staff roster registration requires consent and enforces the time window, cap, and unique IDs', () => {
  const now = CONFIG.first;
  const s = { event: { open: now - MIN, close: now + MIN, cap: 2, squadMax: 4 }, teams: [], rounds: [] };
  const alpha = { name: 'Alpha', members: [{ id: 'a', bgmi: '12345' }], consent: true };
  const beta = { name: 'Beta', members: [{ id: 'b', bgmi: null }], consent: true };
  assert.throws(() => saveRoster(s, { ...alpha, consent: false }, now), /agreed/);
  const team = saveRoster(s, alpha, now);
  assert.throws(() => saveRoster(s, { ...beta, members: [{ id: 'b', bgmi: '12345' }] }, now), /another team/);
  assert.throws(() => saveRoster(s, { ...beta, members: [{ id: 'a' }] }, now), /another team/);
  assert.throws(() => saveRoster(s, { ...alpha, members: [...alpha.members, ...alpha.members] }, now), /duplicate/);
  assert.throws(() => saveRoster(s, beta, now + MIN), /not open/);
  saveRoster(s, beta, now);
  assert.throws(() => saveRoster(s, { ...beta, name: 'Gamma', members: [{ id: 'c' }] }, now), /cap/);
  const updated = saveRoster(s, { ...alpha, name: 'alpha', members: [...alpha.members, { id: 'c' }] }, now);
  assert.equal(updated.id, team.id);
  assert.equal(updated.captain, 'a');
  assert.equal(updated.members.length, 2);
});

test('scoring accepts only the right captain and requires missing results and duplicate placements to be resolved', () => {
  const teams = [{ id: 'a', captain: 'x' }, { id: 'b', captain: 'y' }];
  const group = { no: 1, channelId: 'private', teams: ['a', 'b'] };
  const match = { id: 'r1-g1-m1', group: 1, start: CONFIG.first, scores: {} };
  const s = { teams, rounds: [{ no: 1, status: 'published', groups: [group], matches: [match] }] };
  const input = { id: match.id, actor: 'x', channel: 'private', place: 1 };
  const now = CONFIG.first + MIN;
  assert.throws(() => checkScoreSubmission(s, { ...input, actor: 'teammate' }, now), /Only the registered captain/);
  assert.throws(() => checkScoreSubmission(s, { ...input, channel: 'general' }, now), /own group/);
  assert.throws(() => checkScoreSubmission(s, { ...input, place: 3 }, now), /within the number of teams/);
  assert.throws(() => checkScoreSubmission(s, input, CONFIG.first - MIN), /not accepting/);
  assert.equal(checkScoreSubmission(s, input, now).team.id, 'a');
  assert.throws(() => finalizeMatch(match, group, s, false), /teams?\(s\) have no submission/);
  match.scores = { a: { place: 1 }, b: { place: 1 } };
  assert.throws(() => finalizeMatch(match, group, s, false), /same placement/);
  delete match.scores.b;
  finalizeMatch(match, group, s, true);
  assert.equal(match.scores.b.place, 0);
  assert.equal(match.final, true);
});

test('data is encrypted at rest, isolated by guild, durable, and removable', t => {
  const path = disk(t);
  const s = new Store(path, KEY);
  const proof = s.saveProof(GUILD, { bytes: Buffer.from('synthetic screenshot proof'), extension: 'png' });
  s.update(GUILD, state => { state.event = { privateNote: 'secret-room-123' }; });
  assert.ok(!readFileSync(join(path, GUILD, 'state.enc')).includes('secret-room-123'));
  assert.ok(!readFileSync(s.proofPath(GUILD, proof)).includes('synthetic screenshot proof'));
  const reopened = new Store(path, KEY);
  assert.equal(reopened.get(GUILD).event.privateNote, 'secret-room-123');
  assert.equal(reopened.get(OTHER).event, null);
  assert.equal(reopened.getProof(GUILD, proof).toString(), 'synthetic screenshot proof');
  assert.throws(() => new Store(path, 'ff'.repeat(32)).get(GUILD));
  reopened.sweepProofs(GUILD);
  assert.throws(() => reopened.getProof(GUILD, proof), { code: 'ENOENT' });
  reopened.removeGuild(GUILD);
  assert.deepEqual(reopened.storedGuilds(), []);
});

test('room send persists after a restart; ambiguous sends stay stopped and past matches never send', async t => {
  const path = disk(t);
  const store = new Store(path, KEY);
  const groups = [{ no: 1 }, { no: 2 }];
  const matches = buildSchedule(groups, CONFIG);
  for (const m of matches) m.room = { id: '0012345', password: 'secret', confirmed: true };
  store.update(GUILD, s => { s.event = { key: 'tournament' }; s.rounds.push({ no: 1, groups, matches }); });
  let attempts = 0;
  const send = async () => { attempts++; return { id: 'message' }; };
  const call = (s, m, clock, fn = send) => deliverRoom({ store: s, guildId: GUILD, matchId: m.id, clock: () => clock, send: fn });
  assert.equal(await call(store, matches[0], matches[0].release - 1), false);
  assert.equal(await call(store, matches[0], matches[0].release), true);
  let after = new Store(path, KEY);
  assert.equal(await call(after, matches[0], matches[0].release + 10), false);
  assert.equal(await call(after, matches[1], matches[1].start + DAY), false);
  assert.equal(await call(after, matches[1], matches[1].release, async () => { attempts++; throw Error('offline'); }), false);
  after = new Store(path, KEY);
  assert.equal(after.get(GUILD).rounds[0].matches[1].delivery, 'uncertain');
  assert.equal(await call(after, matches[1], matches[1].release + 10), false);
  assert.equal(attempts, 2);
});

test('invite is guild-installable without Administrator and commands use only guild contexts', () => {
  const url = new URL(inviteLink(GUILD));
  assert.equal(url.origin, 'https://discord.com');
  assert.equal(url.searchParams.get('client_id'), GUILD);
  assert.equal(url.searchParams.get('integration_type'), '0');
  assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
  assert.ok(!url.searchParams.has('guild_id'));
  assert.equal(BigInt(url.searchParams.get('permissions')) & P.Administrator, 0n);
  assert.ok(commands.every(c => c.contexts[0] === 0 && c.integration_types[0] === 0));
});

test('all slash commands fit under /egt without blocking players from the root command', () => {
  assert.deepEqual(commands.map(c => c.name), ['egt']);
  const [root] = commands;
  assert.equal(root.default_member_permissions, undefined);
  const names = new Map(root.options.map(option => [option.name, option]));
  for (const sub of ['setup', 'help', 'status', 'invite', 'privacy', 'data-delete', 'reset']) {
    assert.equal(names.get(sub)?.type, ApplicationCommandOptionType.Subcommand);
  }
  assert.ok(!names.has('team'));
  for (const [group, sub] of [['round', 'publish'], ['roster', 'save'], ['room', 'upload'], ['staff', 'finalize-match']]) {
    const nested = names.get(group);
    assert.equal(nested?.type, ApplicationCommandOptionType.SubcommandGroup);
    assert.ok(nested.options.some(option => option.name === sub && option.type === ApplicationCommandOptionType.Subcommand));
  }
});

test('registration can run without policy URLs, but global startup still requires them', () => {
  const env = { DISCORD_APPLICATION_ID: GUILD, DISCORD_BOT_TOKEN: 'fake-token' };
  assert.equal(registrationConfiguration(env).testGuildId, null);
  assert.throws(() => configuration(env), /Set PRIVACY_URL/);
  assert.equal(configuration({ ...env, DISCORD_TEST_GUILD_ID: OTHER }).privacy, null);
});

test('OCR parsing preserves leading zeros and screenshot fetches accept only Discord attachments', async () => {
  assert.deepEqual(parseRoom('Room ID: 00123456\nRoom Password: HELLO42'), { id: '00123456', password: 'HELLO42' });
  assert.equal(parseRoom('Some numbers: 12345\nLog in with a password'), null);
  await assert.rejects(readScreenshot({ size: 100, url: 'https://cdn.discordapp.com.attacker.invalid/attachments/a' },
    () => assert.fail('Do not fetch arbitrary URLs')), /directly to Discord/);
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ugAAAAASUVORK5CYII=', 'base64');
  for (const path of ['attachments', 'ephemeral-attachments']) {
    const result = await readScreenshot({ size: bytes.length, url: `https://cdn.discordapp.com/${path}/1/2/test.png` },
      (_, options) => { assert.equal(options.redirect, 'error'); return new Response(bytes); });
    assert.equal(result.extension, 'png');
    assert.deepEqual(result.bytes, bytes);
  }
});

test('server commands serialize with the scheduler, without blocking another server', async () => {
  const lock = new GuildLock();
  const actions = [];
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const first = lock.run(GUILD, async () => { actions.push('first'); await gate; });
  const second = lock.run(GUILD, () => actions.push('same server'));
  await lock.run(OTHER, () => actions.push('other server'));
  assert.deepEqual(actions, ['first', 'other server']);
  finish();
  await Promise.all([first, second]);
  assert.deepEqual(actions, ['first', 'other server', 'same server']);
});
