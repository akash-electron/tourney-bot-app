import { ChannelType, OverwriteType, PermissionFlagsBits as P, escapeMarkdown } from 'discord.js';
import { check } from './core.js';

export const QUIET = { parse: [], repliedUser: false };
export const label = text => escapeMarkdown(text).replace(/[\r\n]/g, ' ');
export const staffMarker = event => `bgmi:${event.key}:staff`;
export const groupMarker = (event, round, group) => `bgmi:${event.key}:r${round.no}:g${group.no}`;

export function groupMembers(state, group) {
  const teams = new Set(group.teams);
  return [...new Set(state.teams.filter(t => teams.has(t.id) && t.captain).flatMap(t => t.members.map(m => m.id)))];
}

export function channelOverwrites(guildId, botId, roleId, members = []) {
  const entries = [{ id: guildId, type: OverwriteType.Role, deny: [P.ViewChannel] },
    { id: botId, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.AttachFiles, P.ManageChannels, P.ManageRoles] },
    { id: roleId, type: OverwriteType.Role, allow: [P.ViewChannel] }];
  for (const id of new Set(members)) if (id !== botId) entries.push({ id, type: OverwriteType.Member, allow: [P.ViewChannel] });
  return entries;
}

export function matchesPrivacy(channel, guildId, botId, roleId, members = []) {
  const cache = channel.permissionOverwrites.cache;
  const expected = new Map(channelOverwrites(guildId, botId, roleId, members).map(e => [e.id, e]));
  for (const [id, e] of expected) {
    const entry = cache.get(id);
    if (!entry || entry.type !== e.type || (e.deny ? !entry.deny.has(P.ViewChannel) || entry.allow.has(P.ViewChannel)
      : !entry.allow.has(P.ViewChannel) || entry.deny.has(P.ViewChannel))) return false;
  }
  for (const entry of cache.values()) if (!expected.has(entry.id) && entry.allow.has(P.ViewChannel)) return false;
  // Refuse delivery if anyone except the bot can edit channel access through an overwrite.
  return ![...cache.values()].some(entry => entry.id !== botId && entry.allow.has(P.ManageRoles));
}

export async function fetchManaged(guild, id, marker) {
  if (!id) return null;
  try {
    const channel = await guild.channels.fetch(id, { force: true });
    return channel?.type === ChannelType.GuildText && channel.topic === marker ? channel : null;
  } catch (error) {
    if (Number(error.code) === 10003) return null;
    throw error;
  }
}

export async function privateChannel(guild, id, marker, roleId, members = []) {
  const channel = await fetchManaged(guild, id, marker);
  check(channel && matchesPrivacy(channel, guild.id, guild.client.user.id, roleId, members),
    'Managed channel privacy could not be verified. Restore its original permission overwrites or ask an admin. No secrets were posted.');
  const bot = guild.members.me;
  check(bot && channel.permissionsFor(bot)?.has([P.ViewChannel, P.SendMessages]), 'The bot cannot send to the managed channel.');
  return channel;
}

export async function openManaged(guild, channels, name, marker, roleId, members = []) {
  const existing = channels.find(c => c.type === ChannelType.GuildText && c.topic === marker);
  if (existing) return privateChannel(guild, existing.id, marker, roleId, members);
  check(channels.size < 500, 'The server reached Discord’s channel limit. Clear space before more groups open.');
  check(guild.roles.cache.has(roleId), 'The tournament staff role no longer exists.');
  const channel = await guild.channels.create({ name, topic: marker, type: ChannelType.GuildText,
    permissionOverwrites: channelOverwrites(guild.id, guild.client.user.id, roleId, members), reason: 'BGMI tournament setup' });
  channels.set(channel.id, channel);
  return channel;
}

export async function deleteManaged(guild, id, marker) {
  const channel = await fetchManaged(guild, id, marker);
  if (channel) await channel.delete('BGMI tournament retention or administrator cleanup');
}
