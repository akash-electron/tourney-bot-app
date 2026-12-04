import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Collection, ComponentType, ModalSubmitFields, OverwriteType, PermissionsBitField, PermissionFlagsBits as P } from 'discord.js';
import { roundCommand, setup } from '../src/admin.js';
import { DAY, findMatch, MIN, parseIst } from '../src/core.js';
import { REQUIRED_PERMISSIONS } from '../src/installation.js';
import { deletePlayer, openResultForm, submitResultForm } from '../src/player.js';
import { parseResultId } from '../src/result-ui.js';
import { rosterCommand } from '../src/roster.js';
import { roomCommand, staffCommand } from '../src/staff.js';
import { GuildLock, Store } from '../src/store.js';
import { processGuild } from '../src/worker.js';

const GUILD = '110000000000000000';
const BOT = '210000000000000000';
const ROLE = '310000000000000000';
const ADMIN = '410000000000000000';
const ALPHA = '510000000000000000';
const BETA = '610000000000000000';
const GAMMA = '710000000000000000';
const TEAMMATE = '710000000000000001';
const STAFF = '710000000000000002';

function fakeGuild() {
  const channels = new Collection();
  let id = 810000000000000000n;
  const g = { id: GUILD, client: { user: { id: BOT } },
    members: { me: { permissions: new PermissionsBitField(REQUIRED_PERMISSIONS) } },
    roles: { cache: new Collection([[ROLE, { id: ROLE, managed: false }]]) } };
  g.channels = {
    fetch: async channel => channel ? channels.get(channel) : channels,
    create: async definition => {
      const c = { ...definition, id: String(id++), history: [] };
      const cache = new Collection(definition.permissionOverwrites.map(o => [o.id,
        { ...o, allow: new PermissionsBitField(o.allow), deny: new PermissionsBitField(o.deny) }]));
      c.permissionOverwrites = { cache, delete: async user => cache.delete(user) };
      c.permissionsFor = () => g.members.me.permissions;
      c.send = async payload => {
        const message = { id: String(id++), ...payload };
        c.history.push(message);
        return message;
      };
      c.messages = { edit: async (message, payload) => Object.assign(c.history.find(m => m.id === message), payload) };
      c.delete = async () => channels.delete(c.id);
      channels.set(c.id, c);
      return c;
    },
  };
  return g;
}

function interaction(guild, args, user = ADMIN, channelId = 'general') {
  const option = name => args[name] ?? null;
  return { guild, guildId: guild.id, channelId, user: { id: user }, member: { roles: [ADMIN, STAFF].includes(user) ? [ROLE] : [] },
    memberPermissions: new PermissionsBitField(user === ADMIN ? [P.ManageGuild] : []),
    options: { getRole: option, getString: option, getInteger: option, getBoolean: option, getUser: option, getMember: option } };
}

test('tournament works from setup through qualification against a simulated Discord server', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bgmi-tourney-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const guild = fakeGuild();
  const store = new Store(dir, '23'.repeat(32));
  const lock = new GuildLock();
  let now = parseIst('2026-12-03 09:00');
  t.mock.method(Date, 'now', () => now);
  const cmd = (args, who, where) => interaction(guild, args, who, where);
  await setup(cmd({ name: 'Test Cup', opens: '2026-12-03 08:00', closes: '2026-12-03 10:00', rounds: 2,
    staff_role: { id: ROLE }, squad_min: 1, squad_max: 2 }), store);
  const staff = store.get(GUILD).event.staffChannel;
  const cfg = { number: 1, name: 'First round', first: '2026-12-03 18:00', group_size: 2, games: 1,
    daily: 20, gap: 10, lead: 5, qualifiers: 1 };
  assert.throws(() => roundCommand(cmd(cfg, BETA), store, 'configure'), /Manage Server/);
  roundCommand(cmd(cfg), store, 'configure');
  roundCommand(cmd({ ...cfg, number: 2, name: 'Final', qualifiers: 0, first: '2026-12-04 18:00' }), store, 'configure');
  const alpha = { name: 'Alpha', captain: { id: ALPHA }, player_2: { id: TEAMMATE }, consent: true, bgmi_ids: '12345,12348' };
  await assert.rejects(rosterCommand(cmd(alpha, BETA, staff), store, 'save'), /configured role/);
  await assert.rejects(rosterCommand(cmd(alpha, STAFF), store, 'save'), /private tournament staff channel/);
  assert.match(await rosterCommand(cmd(alpha, STAFF, staff), store, 'save'), /Saved .*Alpha/);
  for (const [id, name] of [[BETA, 'Beta'], [GAMMA, 'Gamma']]) {
    assert.match(await rosterCommand(cmd({ name, captain: { id }, consent: true }, STAFF, staff), store, 'save'), /Saved/);
  }
  const view = await rosterCommand(cmd({ captain: { id: ALPHA } }, STAFF, staff), store, 'view');
  assert.match(view, /Alpha/);
  assert.ok(view.includes(`<@${TEAMMATE}>`) && view.includes('12348'));
  now = parseIst('2026-12-03 10:00');
  await processGuild({ guild, store });
  assert.equal(store.get(GUILD).rounds[0].status, 'draft');
  const preview = roundCommand(cmd({ number: 1 }), store, 'preview');
  assert.equal(preview.files.length, 2);
  assert.match(preview.files[0].attachment.toString(), /r1-g1-m1,1,1,2026-12-03 18:00/);
  roundCommand(cmd({ number: 1 }), store, 'publish');
  roundCommand(cmd({ number: 1, elim_points: 2 }), store, 'scoring');
  assert.equal(store.get(GUILD).rounds[0].config.elimPoints, 2);
  roundCommand(cmd({ match: 'r1-g2-m1', start: '2026-12-03 18:30' }), store, 'move');
  await processGuild({ guild, store });
  const [g1, g2] = store.get(GUILD).rounds[0].groups;
  const firstChannel = await guild.channels.fetch(g1.channelId);
  const secondChannel = await guild.channels.fetch(g2.channelId);
  assert.ok(firstChannel.permissionOverwrites.cache.has(ALPHA));
  assert.ok(firstChannel.permissionOverwrites.cache.has(TEAMMATE));
  assert.ok(!firstChannel.permissionOverwrites.cache.has(BETA));
  assert.ok(secondChannel.permissionOverwrites.cache.has(BETA));
  assert.ok(!secondChannel.permissionOverwrites.cache.has(ALPHA));
  assert.ok(firstChannel.permissionOverwrites.cache.get(GUILD).deny.has(P.ViewChannel));
  const panel = firstChannel.history.find(m => m.id === g1.resultPanel);
  const button = panel.components[0].toJSON().components[0];
  assert.equal(button.label, 'Submit result');
  const resultId = parseResultId(button.custom_id);
  assert.equal(resultId.matchId, 'r1-g1-m1');
  const resultButton = who => ({ ...cmd({}, who, firstChannel.id), customId: button.custom_id });
  await assert.rejects(openResultForm(resultButton(ALPHA), store, resultId), /not accepting/);

  const first = { match: 'r1-g1-m1', room_id: '0012345', room_password: 'privateA' };
  const second = { match: 'r1-g2-m1', room_id: '0012346', room_password: 'privateB' };
  await assert.rejects(roomCommand(cmd(first, BETA, staff), store, lock, 'set'), /configured role/);
  await roomCommand(cmd(first, ADMIN, staff), store, lock, 'set');
  await roomCommand(cmd(second, ADMIN, staff), store, lock, 'set');
  now = parseIst('2026-12-03 17:55');
  // A stray overwrite permitting the opposing captain must block delivery.
  firstChannel.permissionOverwrites.cache.set(BETA, { id: BETA, type: OverwriteType.Member,
    allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() });
  await processGuild({ guild, store });
  assert.ok(!firstChannel.history.some(m => m.content.includes('privateA')));
  firstChannel.permissionOverwrites.cache.delete(BETA);
  await processGuild({ guild, store });
  assert.equal(firstChannel.history.filter(m => m.content.includes('privateA')).length, 1);
  await roomCommand(cmd({ ...first, room_password: 'updatedA' }, ADMIN, staff), store, lock, 'set');
  assert.equal(firstChannel.history.filter(m => m.content.includes('updatedA')).length, 1);
  assert.equal(firstChannel.history.filter(m => m.content.includes('privateA')).length, 0);
  now = parseIst('2026-12-03 18:05');
  await processGuild({ guild, store });
  assert.ok(!secondChannel.history.some(m => m.content.includes('privateB')));
  now = parseIst('2026-12-03 18:25');
  await processGuild({ guild, store });
  assert.equal(secondChannel.history.filter(m => m.content.includes('privateB')).length, 1);
  assert.ok(!firstChannel.history.some(m => m.content.includes('privateB')));

  now += 40 * MIN;
  assert.throws(() => roundCommand(cmd({ number: 1, elim_points: 3 }), store, 'scoring'), /Scoring locks/);
  assert.equal(firstChannel.history.filter(m => m.components).length, 1);
  await assert.rejects(openResultForm(resultButton(TEAMMATE), store, resultId), /Only the registered captain/);
  await assert.rejects(openResultForm({ ...resultButton(ALPHA), channelId: secondChannel.id }, store, resultId), /own group/);
  let modal;
  const result = { ...resultButton(ALPHA), showModal: async builder => { modal = builder.toJSON(); } };
  await openResultForm(result, store, resultId);
  assert.equal(modal.custom_id, button.custom_id);
  assert.deepEqual(modal.components.map(label => label.component.custom_id), ['position', 'finishes', 'screenshot']);
  assert.equal(modal.components[2].component.type, ComponentType.FileUpload);
  const image = { size: 15, url: 'https://cdn.discordapp.com/ephemeral-attachments/1/2/result.png' };
  const fields = (position, finishes, uploads = new Collection([['2', image]])) => new ModalSubmitFields([
    { component: { type: ComponentType.TextInput, customId: 'position', value: position } },
    { component: { type: ComponentType.TextInput, customId: 'finishes', value: finishes } },
    { component: { type: ComponentType.FileUpload, customId: 'screenshot', attachments: uploads } },
  ]);
  const proofBytes = Buffer.from('synthetic screenshot proof');
  const reader = async upload => { assert.equal(upload, image); return { bytes: proofBytes, extension: 'png' }; };
  const submit = (fields, id = resultId) => submitResultForm({ ...result, fields }, store, lock, id, reader);
  await assert.rejects(submit(fields('1', '3'), { ...resultId, key: '0'.repeat(14) }), /older tournament/);
  await assert.rejects(submit(fields('1', '151')), /whole number/);
  await assert.rejects(submit(fields('1', '3', new Collection())), /Attach one screenshot/);
  assert.match(await submit(fields('1', '3')), /Alpha.*16.*pending staff review/);
  const review = await staffCommand(cmd({ match: first.match }, STAFF, staff), store, 'review');
  assert.ok(review.includes(`<@${ALPHA}>`) && review.includes('#1, 3 elims'));
  const proof = await staffCommand(cmd({ match: first.match, slot: 1 }, STAFF, staff), store, 'proof');
  assert.deepEqual(proof.files[0].attachment, proofBytes);
  await staffCommand(cmd({ match: first.match, slot: 1, placement: 1, eliminations: 3 }, ADMIN, staff), store, 'score');
  await assert.rejects(submit(fields('1', '5')), /already reviewed/);
  await staffCommand(cmd({ match: first.match, slot: 2, placement: 2, eliminations: 1 }, ADMIN, staff), store, 'score');
  await staffCommand(cmd({ match: second.match, slot: 1, placement: 1, eliminations: 2 }, ADMIN, staff), store, 'score');
  for (const match of [first.match, second.match]) await staffCommand(cmd({ match }, ADMIN, staff), store, 'finalize-match');
  assert.match(roundCommand(cmd({ number: 1 }), store, 'finalize'), /2 teams qualified/);
  await processGuild({ guild, store });
  const state = store.get(GUILD);
  assert.equal(state.rounds[1].status, 'draft');
  assert.deepEqual(state.rounds[1].groups.flatMap(g => g.teams).sort(), state.teams.filter(x => x.captain !== GAMMA).map(x => x.id).sort());
  assert.deepEqual(firstChannel.history.find(m => m.content.includes('Qualifying captains')).allowedMentions.users, [ALPHA]);
  assert.equal(findMatch(state, first.match).match.room, undefined);

  await deletePlayer(cmd({ confirm: true }, GAMMA), store);
  assert.ok(!firstChannel.permissionOverwrites.cache.has(GAMMA));
  assert.ok(!store.get(GUILD).teams.some(x => x.captain === GAMMA || x.members.some(m => m.id === GAMMA)));

  now += 8 * DAY;
  for (let i = 0; i < 3; i++) await processGuild({ guild, store });
  assert.equal(await guild.channels.fetch(g1.channelId), undefined);
  assert.equal(store.get(GUILD).rounds[0].archived, true);
});
