import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const EMPTY = () => ({ event: null, teams: [], configs: {}, rounds: [] });
const SNOWFLAKE = /^\d{17,20}$/;

export function isDiscordId(id) { return SNOWFLAKE.test(id ?? ''); }

function atomicWrite(path, content) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temp, 'wx', 0o600);
    try { writeFileSync(fd, content); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export class Store {
  constructor(dir, keyHex) {
    if (!/^[a-f0-9]{64}$/i.test(keyHex ?? '')) throw new Error('DATA_KEY_HEX must be 64 hex characters.');
    this.dir = resolve(dir);
    this.key = Buffer.from(keyHex, 'hex');
    this.cache = new Map();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  seal(bytes, context) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  }

  unseal(bytes, context) {
    const cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  }

  guildDir(guild) {
    if (!isDiscordId(guild)) throw new Error('Invalid guild ID.');
    return join(this.dir, guild);
  }

  get(guild) {
    if (!this.cache.has(guild)) {
      try {
        const data = this.unseal(readFileSync(join(this.guildDir(guild), 'state.enc')), `${guild}/state`);
        this.cache.set(guild, JSON.parse(data.toString()));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        this.cache.set(guild, EMPTY());
      }
    }
    return this.cache.get(guild); // read-only; use update for changes
  }

  update(guild, change) {
    const state = structuredClone(this.get(guild));
    const result = change(state);
    if (result?.then) throw new Error('Store transactions must be synchronous.');
    const dir = this.guildDir(guild);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWrite(join(dir, 'state.enc'), this.seal(Buffer.from(JSON.stringify(state)), `${guild}/state`));
    this.cache.set(guild, state);
    return result;
  }

  proofPath(guild, key) {
    if (!/^[0-9a-f-]{36}\.(png|jpg)$/.test(key)) throw new Error('Invalid proof key.');
    return join(this.guildDir(guild), `proof-${key}.enc`);
  }

  saveProof(guild, { bytes, extension }) {
    const key = `${randomUUID()}.${extension}`;
    mkdirSync(this.guildDir(guild), { recursive: true, mode: 0o700 });
    atomicWrite(this.proofPath(guild, key), this.seal(bytes, `${guild}/${key}`));
    return key;
  }

  getProof(guild, key) {
    return this.unseal(readFileSync(this.proofPath(guild, key)), `${guild}/${key}`);
  }

  removeProof(guild, key) {
    if (key) rmSync(this.proofPath(guild, key), { force: true });
  }

  sweepProofs(guild) {
    const used = new Set(this.get(guild).rounds.flatMap(r => r.matches.flatMap(m =>
      Object.values(m.scores).map(s => s.proof).filter(Boolean))));
    for (const name of readdirSync(this.guildDir(guild))) {
      const key = /^proof-([0-9a-f-]{36}\.(?:png|jpg))\.enc$/.exec(name)?.[1];
      if (key && !used.has(key)) this.removeProof(guild, key);
      else if (/^(?:state\.enc|proof-[0-9a-f-]{36}\.(?:png|jpg)\.enc)\.[0-9a-f-]{36}\.tmp$/.test(name)) {
        rmSync(join(this.guildDir(guild), name), { force: true });
      }
    }
  }

  storedGuilds() {
    return readdirSync(this.dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && isDiscordId(entry.name))
      .map(entry => entry.name);
  }

  removeGuild(guild) {
    const dir = this.guildDir(guild);
    // Only an exact validated guild directory inside this app's data directory.
    rmSync(dir, { recursive: true, force: true });
    this.cache.delete(guild);
  }
}

export class GuildLock {
  tails = new Map();

  async run(guild, fn) {
    const prev = this.tails.get(guild) ?? Promise.resolve();
    let release;
    const end = new Promise(resolve => { release = resolve; });
    this.tails.set(guild, end);
    await prev;
    try { return await fn(); }
    finally {
      release();
      if (this.tails.get(guild) === end) this.tails.delete(guild);
    }
  }
}
