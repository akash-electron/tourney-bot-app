import { PermissionFlagsBits as P } from 'discord.js';
import { isDiscordId } from './store.js';

export const REQUIRED_PERMISSIONS = [
  P.ViewChannel, P.SendMessages, P.ManageChannels, P.ManageRoles, P.AttachFiles,
];

function validateApplicationId(appId) {
  if (!isDiscordId(appId)) throw new Error('Set DISCORD_APPLICATION_ID to the application ID from Developer Portal.');
}

export function inviteLink(appId) {
  validateApplicationId(appId);
  const url = new URL('https://discord.com/oauth2/authorize');
  url.search = new URLSearchParams({ client_id: appId, integration_type: '0', scope: 'bot applications.commands',
    permissions: REQUIRED_PERMISSIONS.reduce((all, bit) => all | bit, 0n).toString() });
  return url.href;
}

function publicUrl(env, name, required) {
  const value = env[name];
  if (!value && !required) return null;
  let url;
  try { url = new URL(value); } catch { /* use the setup error below */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
    /^(localhost|127\.|\[|example\.)/i.test(url.hostname) || !url.hostname.includes('.')) {
    throw new Error(`Set ${name} to your real public HTTPS page before enabling public installs.`);
  }
  return url.href;
}

export function registrationConfiguration(env = process.env) {
  const applicationId = env.DISCORD_APPLICATION_ID;
  const token = env.DISCORD_BOT_TOKEN;
  const testGuildId = env.DISCORD_TEST_GUILD_ID || null;
  validateApplicationId(applicationId);
  if (testGuildId && !isDiscordId(testGuildId)) throw new Error('DISCORD_TEST_GUILD_ID is not a valid server ID.');
  if (!token) throw new Error('Set DISCORD_BOT_TOKEN privately in .env.');
  return { applicationId, token, testGuildId };
}

export function configuration(env = process.env) {
  const config = registrationConfiguration(env);
  const requirePublicUrls = !config.testGuildId;
  return { ...config, invite: inviteLink(config.applicationId),
    privacy: publicUrl(env, 'PRIVACY_URL', requirePublicUrls), terms: publicUrl(env, 'TERMS_URL', requirePublicUrls),
    support: publicUrl(env, 'SUPPORT_URL', requirePublicUrls) };
}
