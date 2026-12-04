import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationCommandOptionType as Option, PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import { commands } from '../src/commands.js';
import { helpPages } from '../src/help.js';

const event = { staffRole: '310000000000000000', staffChannel: '810000000000000000' };
const member = (permissions = [], roles = []) => ({ member: { roles }, memberPermissions: new PermissionsBitField(permissions) });

test('admin help covers the live command schema in readable role sections', () => {
  const pages = helpPages(member([P.ManageGuild]), event);
  assert.equal(pages.length, 3);
  assert.match(pages[0], /Tournament admin.*Manage Server/);
  assert.match(pages[1], new RegExp(`Tournament staff.*<#${event.staffChannel}>`));
  assert.match(pages[2], /Players and captains/);
  for (const page of pages) assert.ok(page.length < 1850);
  const documented = new Set([...pages.join('\n').matchAll(/`(\/egt [a-z-]+(?: [a-z-]+)?)`/g)].map(m => m[1]));
  const registered = commands[0].options.flatMap(o => o.type === Option.SubcommandGroup
    ? o.options.map(child => `/egt ${o.name} ${child.name}`) : [`/egt ${o.name}`]);
  assert.deepEqual([...documented].sort(), registered.filter(command => command !== '/egt help').sort());
});

test('staff and participants see only the sections useful to them', () => {
  const staff = helpPages(member([], { cache: new Map([[event.staffRole, {}]]) }), event);
  assert.equal(staff.length, 2);
  assert.match(staff[0], /\/egt roster save/);
  assert.doesNotMatch(staff.join('\n'), /\/egt round publish/);
  const player = helpPages(member(), event);
  assert.equal(player.length, 1);
  assert.match(player[0], /Submit result.*Position.*Total finishes.*screenshot/);
  assert.doesNotMatch(player[0], /\/egt (round|team|staff|roster|room)\b/);
  assert.match(helpPages(member([P.ManageGuild]), null)[1], /#send-idpass.*\/egt setup/);
});
