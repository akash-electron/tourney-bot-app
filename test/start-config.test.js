import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { startConfiguration } from '../src/start-config.js';

const APP = '100000000000000001';
const SERVER = '100000000000000002';
const OTHER = '100000000000000003';
const env = Object.freeze({ DISCORD_APPLICATION_ID: APP, DISCORD_BOT_TOKEN: 'fake-token' });

function terminal(answers) {
  const prompt = new EventEmitter();
  const output = [];
  prompt.question = async () => {
    assert.ok(answers.length, 'Unexpected terminal question');
    return answers.shift();
  };
  prompt.close = () => prompt.emit('close');
  return { options: { interactive: true, openPrompt: () => prompt, write: text => output.push(text) }, output };
}

test('startup prints the invite and limits preview mode to the explicitly chosen server', async () => {
  const { options, output } = terminal(['', '3', '2']);
  let lookups = 0;
  const config = await startConfiguration(env, { ...options, listServers: async () => ++lookups === 1 ? [] : [
    { id: OTHER, name: 'Not my server' }, { id: SERVER, name: 'My server\x1b[2J' },
  ] });
  assert.equal(lookups, 2);
  assert.equal(config.testGuildId, SERVER);
  assert.equal(config.privacy, null);
  assert.match(output.join(''), /discord\.com\/oauth2\/authorize/);
  assert.match(output.join(''), /Enter a number from the list/);
  assert.ok(!output.join('').includes('\x1b'));
  assert.equal(env.DISCORD_TEST_GUILD_ID, undefined);
});

test('preview can quit before choosing a server', async () => {
  const { options } = terminal(['q']);
  assert.equal(await startConfiguration(env, { ...options, listServers: async () => [] }), null);
});

test('unattended startup requires an explicit server or all policy URLs', async () => {
  const hooks = { interactive: false, listServers: () => assert.fail('No lookup needed') };
  await assert.rejects(startConfiguration(env, hooks), /set DISCORD_TEST_GUILD_ID/);
  assert.equal((await startConfiguration({ ...env, DISCORD_TEST_GUILD_ID: SERVER }, hooks)).testGuildId, SERVER);
  const config = await startConfiguration({ ...env, PRIVACY_URL: 'https://bot.invalid/privacy',
    TERMS_URL: 'https://bot.invalid/terms', SUPPORT_URL: 'https://bot.invalid/support' }, hooks);
  assert.equal(config.testGuildId, null);
  assert.equal(config.privacy, 'https://bot.invalid/privacy');
});
