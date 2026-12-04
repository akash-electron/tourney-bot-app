import { REST, Routes } from 'discord.js';
import { commands } from './commands.js';
import { registrationConfiguration } from './installation.js';

try {
  const config = registrationConfiguration();
  const rest = new REST({ version: '10' }).setToken(config.token);
  const route = config.testGuildId ? Routes.applicationGuildCommands(config.applicationId, config.testGuildId)
    : Routes.applicationCommands(config.applicationId);
  const body = config.testGuildId ? commands.map(({ contexts, integration_types, ...entry }) => entry) : commands;
  await rest.put(route, { body });
  console.log(`Registered ${body.map(command => `/${command.name}`).join(', ')} ${config.testGuildId ? 'in the configured server' : 'globally'}.`);
} catch (error) {
  // Avoid dumping serialized Discord request bodies or credentials.
  console.error(error.status ? `Command registration failed (Discord HTTP ${error.status}, code ${error.code}).` : error.message);
  process.exitCode = 1;
}
