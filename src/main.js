import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { adminOnly, roundCommand, setup } from './admin.js';
import { QUIET } from './channels.js';
import { COMMAND_NAME } from './commands.js';
import { check, MIN, UserError } from './core.js';
import { helpPages } from './help.js';
import { deletePlayer, eventStatus, openResultForm, submitResultForm } from './player.js';
import { parseResultId } from './result-ui.js';
import { rosterCommand } from './roster.js';
import { startConfiguration } from './start-config.js';
import { roomCommand, staffCommand } from './staff.js';
import { GuildLock, Store } from './store.js';
import { processGuild, splitLines } from './worker.js';

function noteError(location, error) {
  // API errors can include request bodies. Never log tokens, command options, or room/proof content.
  const code = typeof error.code === 'number' || /^[A-Z_0-9]+$/.test(String(error.code)) ? ` code=${error.code}` : '';
  console.error(`${location}: ${error.name}${code}`);
}

async function dispatch(i, config, store, lock) {
  const group = i.options.getSubcommandGroup(false);
  const sub = i.options.getSubcommand();
  const guild = i.guildId;
  if (group === 'room') return roomCommand(i, store, lock, sub);
  return lock.run(guild, () => {
    if (group === 'round') return roundCommand(i, store, sub);
    if (group === 'staff') return staffCommand(i, store, sub);
    if (group === 'roster') return rosterCommand(i, store, sub);
    check(!group, 'Unknown command group.');
    const state = store.get(guild);
    if (sub === 'invite') return `${config.invite}${config.testGuildId ? '\nThis bot is currently configured for its test server only.' : ''}`;
    if (sub === 'privacy') return [
      'We use your Discord user ID, team details, BGMI player ID, and explicitly submitted results to run this server’s tournament. No chat history is collected. Unfinished events can be cleared by server staff. Finished event data is scheduled for removal after seven days. Use `/egt data-delete` to withdraw and delete stored player data.',
      config.privacy && `Privacy policy: ${config.privacy}`, config.terms && `Terms: ${config.terms}`,
      config.support && `Support and data requests: ${config.support}`,
    ].filter(Boolean).join('\n');
    if (sub === 'help') return { pages: helpPages(i, state.event) };
    if (sub === 'status') return eventStatus(state);
    if (sub === 'setup') return setup(i, store);
    if (sub === 'data-delete') return deletePlayer(i, store);
    if (sub === 'reset') {
      adminOnly(i);
      check(i.options.getBoolean('confirm', true), 'Confirm that the server’s event and group channels will be removed.');
      check(state.event, 'No tournament data to reset.');
      // Existing event stays unavailable until managed-channel cleanup completes.
      store.update(guild, draft => { draft.event.resetting = true; });
      return 'Reset queued. The bot will delete its tournament channels and stored data in batches.';
    }
    throw new UserError('Unknown command.');
  });
}

async function handleInteraction(i, config, store, lock) {
  if (!i.inCachedGuild()) return;
  if (config.testGuildId && i.guildId !== config.testGuildId) return;
  const resultId = (i.isButton() || i.isModalSubmit()) && parseResultId(i.customId);
  if (!resultId && (!i.isChatInputCommand() || i.commandName !== COMMAND_NAME)) return;
  const action = resultId ? 'Captain result form' : `/${i.commandName}`;
  const errorText = error => {
    if (error instanceof UserError) return error.message;
    noteError(action, error);
    return 'The request failed. Please retry, or ask staff to check the bot permissions and server log.';
  };
  if (resultId && i.isButton()) {
    try { await openResultForm(i, store, resultId); }
    catch (error) { await i.reply({ content: errorText(error), flags: MessageFlags.Ephemeral, allowedMentions: QUIET }); }
    return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const output = resultId ? await submitResultForm(i, store, lock, resultId) : await dispatch(i, config, store, lock);
    const { pages, ...payload } = typeof output === 'string' ? { content: output } : output;
    const chunks = (pages ?? [payload.content ?? 'Done.']).flatMap(splitLines);
    await i.editReply({ ...payload, content: chunks.shift() ?? 'Done.', allowedMentions: QUIET });
    for (const content of chunks) await i.followUp({ content, flags: MessageFlags.Ephemeral, allowedMentions: QUIET });
  } catch (error) {
    await i.editReply({ content: errorText(error), allowedMentions: QUIET });
  }
}

async function run() {
  const config = await startConfiguration();
  if (!config) return;
  const store = new Store(process.env.DATA_DIR || './data', process.env.DATA_KEY_HEX);
  const lock = new GuildLock();
  const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: QUIET });
  const backoff = new Map();
  let timer;
  let ticking = false;
  let stopping = false;

  async function tick() {
    if (ticking || stopping || !client.isReady()) return;
    ticking = true;
    try {
      const ids = store.storedGuilds().filter(id => !config.testGuildId || id === config.testGuildId);
      for (let offset = 0; offset < ids.length && !stopping; offset += 3) {
        await Promise.all(ids.slice(offset, offset + 3).map(async id => {
          const guild = client.guilds.cache.get(id);
          if (!guild?.available || Date.now() < (backoff.get(id) ?? 0)) return;
          try { await lock.run(id, () => processGuild({ guild, store })); }
          catch (error) { backoff.set(id, Date.now() + MIN); noteError(`Scheduler ${id}`, error); }
        }));
      }
    } finally { ticking = false; }
  }

  client.once(Events.ClientReady, ready => {
    if (ready.application?.id !== config.applicationId) {
      stopping = true;
      console.error('DISCORD_APPLICATION_ID does not match the bot token. Correct .env before starting.');
      ready.destroy();
      process.exitCode = 1;
      return;
    }
    console.log(`Connected as ${ready.user.tag}. ${config.testGuildId ? 'Test-server mode.' : 'Global mode.'}`);
    const kickoff = async () => {
      // A guild not in the completed initial Gateway snapshot was uninstalled while offline.
      // Unavailable guilds present in the snapshot are kept.
      for (const id of store.storedGuilds()) {
        if (config.testGuildId && id !== config.testGuildId) continue;
        if (ready.guilds.cache.has(id)) store.sweepProofs(id);
        else store.removeGuild(id);
      }
      if (stopping) return;
      const trigger = () => { void tick().catch(error => noteError('Scheduler', error)); };
      timer = setInterval(trigger, 10_000);
      trigger();
    };
    void kickoff().catch(error => noteError('Storage startup', error));
  });
  client.on(Events.InteractionCreate, i => {
    void handleInteraction(i, config, store, lock).catch(error => noteError('Interaction response', error));
  });
  client.on(Events.GuildDelete, guild => {
    if (!config.testGuildId || guild.id === config.testGuildId) {
      void lock.run(guild.id, () => { store.removeGuild(guild.id); backoff.delete(guild.id); })
        .catch(error => noteError('Server uninstall cleanup', error));
    }
  });
  client.on(Events.Error, error => noteError('Discord Gateway', error));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    stopping = true;
    clearInterval(timer);
    client.destroy();
  });
  await client.login(config.token);
}

try { await run(); }
catch (error) {
  if (error instanceof UserError || (error instanceof Error && /^(Set |DATA_KEY_HEX|DISCORD_TEST_GUILD_ID)/.test(error.message))) console.error(error.message);
  else noteError('Bot startup', error);
  process.exitCode = 1;
}
