import { createInterface } from 'node:readline/promises';
import { REST, Routes } from 'discord.js';
import { UserError } from './core.js';
import { configuration, inviteLink, registrationConfiguration } from './installation.js';
import { isDiscordId } from './store.js';

const POLICY_KEYS = ['PRIVACY_URL', 'TERMS_URL', 'SUPPORT_URL'];

async function installedServers(token) {
  const rest = new REST({ version: '10' }).setToken(token);
  try {
    return await rest.get(Routes.userGuilds(), { query: new URLSearchParams({ limit: '200' }) });
  } catch (error) {
    const status = Number.isInteger(error.status) ? ` (Discord HTTP ${error.status})` : '';
    throw new UserError(`Could not list the bot’s servers${status}. Check the bot token and your connection.`);
  }
}

export async function startConfiguration(env = process.env, {
  interactive = Boolean(process.stdin.isTTY),
  write = text => process.stdout.write(text),
  listServers = installedServers,
  openPrompt = () => createInterface({ input: process.stdin, output: process.stdout }),
} = {}) {
  const base = registrationConfiguration(env);
  if (base.testGuildId || POLICY_KEYS.every(key => env[key]?.trim())) return configuration(env);

  const invite = inviteLink(base.applicationId);
  if (!interactive) {
    throw new UserError(`Public startup requires the privacy, terms, and support URLs. To start in one server, add the bot using ${invite} and set DISCORD_TEST_GUILD_ID, or run pnpm start in an interactive terminal to choose a server.`);
  }

  async function servers() {
    return (await listServers(base.token)).filter(server => isDiscordId(server.id));
  }

  let choices = await servers();
  const prompt = openPrompt();
  const controller = new AbortController();
  const onClose = () => controller.abort();
  prompt.once('close', onClose);
  const ask = text => prompt.question(text, { signal: controller.signal });
  try {
    write('Single-server setup: policy URLs are not set. Only the server you choose will run the bot.\n');
    while (!choices.length) {
      write(`The bot isn’t installed in a Discord server yet. Add it to your existing server using:\n${invite}\n`);
      if ((await ask('Press Enter after inviting it, or type q to quit: ')).trim().toLowerCase() === 'q') return null;
      choices = await servers();
    }

    choices.forEach(({ name, id }, n) => {
      const cleanName = String(name ?? 'Discord server').replace(/[\p{Cc}\p{Cf}]/gu, ' ');
      write(`  ${n + 1}. ${cleanName} (${id})\n`);
    });
    while (true) {
      const answer = (await ask('Choose a server number, or type q to quit: ')).trim().toLowerCase();
      if (answer === 'q') return null;
      const selected = /^[1-9]\d*$/.test(answer) && choices[Number(answer) - 1];
      if (selected) {
        write(`Starting in one server. To remember this choice, add DISCORD_TEST_GUILD_ID=${selected.id} to .env.\n`);
        return configuration({ ...env, DISCORD_TEST_GUILD_ID: selected.id });
      }
      write('Enter a number from the list.\n');
    }
  } catch (error) {
    if (controller.signal.aborted) return null;
    throw error;
  } finally {
    prompt.removeListener('close', onClose);
    prompt.close();
  }
}
