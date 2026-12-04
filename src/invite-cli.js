import { inviteLink } from './installation.js';

try { console.log(inviteLink(process.env.DISCORD_APPLICATION_ID)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
