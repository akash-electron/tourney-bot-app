import { AttachmentBuilder, PermissionFlagsBits as P } from 'discord.js';
import { active } from './admin.js';
import { check, DAY, finalizeMatch, findMatch, scorePoints, timestamp } from './core.js';
import { groupMarker, groupMembers, label, privateChannel, QUIET, staffMarker } from './channels.js';
import { readRoomImage, readScreenshot } from './images.js';
import { roomText } from './worker.js';

function manualRoom(o) {
  const id = o.getString('room_id', true).trim();
  const password = o.getString('room_password', true).trim();
  check(/^\d{5,16}$/.test(id) && /^[A-Za-z0-9_-]{1,32}$/.test(password),
    'Enter a numeric room ID and a temporary BGMI room code using letters, digits, hyphen, or underscore.');
  return { id, password, confirmed: true };
}

export function hasStaffRole(i, roleId) {
  const roles = i.member?.roles;
  return Boolean(roleId && (roles?.cache?.has(roleId) ?? roles?.includes?.(roleId)));
}

function staffAccess(i, state) {
  const event = active(state);
  check((hasStaffRole(i, event.staffRole) || i.memberPermissions?.has(P.ManageGuild)) && i.channelId === event.staffChannel,
    'Use this command from the private tournament staff channel with the configured role.');
  return event;
}

export async function ensureStaff(i, state) {
  const event = staffAccess(i, state);
  await privateChannel(i.guild, event.staffChannel, staffMarker(event), event.staffRole);
  return event;
}

function editableRoom(state, id, now) {
  const found = findMatch(state, id);
  check(found.round.status === 'published' && now < found.match.start && !found.match.final,
    'Only prepare rooms for upcoming published matches.');
  return found.match;
}

export async function roomCommand(i, store, lock, sub) {
  const gid = i.guildId;
  const o = i.options;
  if (sub === 'upload') {
    const id = o.getString('match', true);
    const before = store.get(gid);
    const key = (await ensureStaff(i, before)).key;
    const original = editableRoom(before, id, Date.now());
    check(!original.delivery, 'Room details already went out or delivery is uncertain.');
    const captured = await readRoomImage(await readScreenshot(o.getAttachment('screenshot', true)));
    check(captured, 'The room ID/password couldn’t be read reliably. Crop to the labelled fields or use `/egt room set`.');
    return lock.run(gid, async () => {
      const state = store.get(gid);
      check((await ensureStaff(i, state)).key === key, 'This tournament changed while the screenshot was being read.');
      store.update(gid, s => {
        const m = editableRoom(s, id, Date.now());
        check(!m.delivery && m.revision === original.revision && (m.roomVersion ?? 0) === (original.roomVersion ?? 0),
          'The room or schedule changed. Recheck before uploading again.');
        m.roomVersion = (m.roomVersion ?? 0) + 1;
        m.room = { ...captured, confirmed: false, uploader: i.user.id };
      });
      return `OCR preview for \`${id}\`: room ID \`${captured.id}\`, room password \`${captured.password}\`. ` +
        'Check the values, then run `/egt room confirm` or correct them using `/egt room set`.';
    });
  }

  return lock.run(gid, async () => {
    const state = store.get(gid);
    const event = await ensureStaff(i, state);
    const now = Date.now();
    if (sub === 'next') {
      const matches = state.rounds.filter(r => r.status === 'published').flatMap(r => r.matches)
        .filter(m => m.start > now && !m.final && m.delivery !== 'sent').sort((a, b) => a.start - b.start).slice(0, 12);
      return matches.length ? matches.map(m => `\`${m.id}\` · start ${timestamp(m.start)} · release ${timestamp(m.release)} · ` +
        (m.delivery === 'uncertain' ? 'verify delivery' : m.room?.confirmed ? 'ready' : m.room ? 'awaiting confirmation' : 'needs room')).join('\n') :
        'No pending upcoming rooms.';
    }
    const id = o.getString('match', true);
    const current = editableRoom(state, id, now);
    if (sub === 'set' && current.delivery === 'sent') {
      const room = manualRoom(o);
      const { round, group } = findMatch(state, id);
      const channel = await privateChannel(i.guild, group.channelId, groupMarker(event, round, group), event.staffRole,
        groupMembers(state, group));
      check(Date.now() < current.start, 'This match has already started.');
      await channel.messages.edit(current.messageId, { content: roomText(id, room, current.start), allowedMentions: QUIET });
      store.update(gid, s => { findMatch(s, id).match.room = room; });
      return `Updated the existing room post for \`${id}\`. No duplicate post was sent.`;
    }
    return store.update(gid, s => {
      const m = editableRoom(s, id, now);
      if (sub === 'retry') {
        check(o.getBoolean('verified_missing', true) && m.delivery === 'uncertain', 'Verify that the group did not already receive it.');
        delete m.delivery;
        m.alerted = false;
        return `Retry queued for \`${id}\`. Check the group channel before start.`;
      }
      check(!m.delivery, 'Room details already went out or delivery is uncertain.');
      if (sub === 'set') {
        m.room = manualRoom(o);
      } else {
        check(sub === 'confirm' && m.room && !m.room.confirmed && m.room.uploader === i.user.id,
          'Only the staff member who saw the current OCR preview can confirm it; otherwise use `/egt room set`.');
        m.room.confirmed = true;
        delete m.room.uploader;
      }
      m.roomVersion = (m.roomVersion ?? 0) + 1;
      m.alerted = false;
      return `Room details confirmed for \`${id}\`. ${now < m.release ? `Release: ${timestamp(m.release)}.` : 'The next delivery run will try to post them before the start.'}`;
    });
  });
}

export async function staffCommand(i, store, sub) {
  const gid = i.guildId;
  const state = store.get(gid);
  await ensureStaff(i, state);
  const o = i.options;
  const now = Date.now();
  if (sub === 'health') {
    const issues = state.rounds.filter(r => r.status === 'published').flatMap(r => r.matches)
      .filter(m => !m.final && m.release <= now && m.start + DAY > now && m.delivery !== 'sent');
    return issues.length ? `${issues.length} room(s) need attention:\n` + issues.slice(0, 15)
      .map(m => `\`${m.id}\` · ${m.delivery === 'uncertain' ? 'uncertain send' : m.start <= now ? 'start time passed' : 'pending delivery'}`).join('\n') :
      'No overdue or uncertain room deliveries in the last day.';
  }
  const id = o.getString('match', true);
  const { round, group, match } = findMatch(state, id);
  check(round.status !== 'draft', 'The match has not been published.');
  const teamId = group.teams[(o.getInteger('slot') ?? 0) - 1];
  const proof = match.scores[teamId]?.proof;
  if (sub === 'proof') {
    check(teamId && proof, 'No proof is available for that team slot.');
    return { content: `Screenshot for \`${id}\`, team slot ${o.getInteger('slot')}. Staff only.`,
      files: [new AttachmentBuilder(store.getProof(gid, proof), { name: `result.${proof.split('.').at(-1)}` })] };
  }
  if (sub === 'review') {
    const rows = group.teams.map((tid, index) => {
      const score = match.scores[tid];
      const team = state.teams.find(t => t.id === tid);
      return `${index + 1}. ${label(team?.name ?? 'Withdrawn team')}${team?.captain ? ` (<@${team.captain}>)` : ''} — ${score ?
        `${score.place ? `#${score.place}, ${score.elims} elims` : 'DNP'}, ${scorePoints(round.config, score)} pts${score.proof ? ' (proof)' : ''}` : 'missing'}`;
    });
    return `**Review \`${id}\`** (${match.final ? 'final' : 'open'})\n${rows.join('\n')}`;
  }
  check(round.status === 'published' && match.start <= now, 'Scoring opens at match start and locks when the round is finalized.');
  return store.update(gid, s => {
    const { round: r, group: g, match: m } = findMatch(s, id);
    if (sub === 'reopen-match') {
      check(m.final, 'This match is not finalized.');
      m.final = false;
      (r.audit ??= []).push({ action: 'reopened match', match: m.id, time: now });
      return `\`${id}\` reopened for corrections.`;
    }
    check(!m.final, 'Reopen this match first to make corrections.');
    if (sub === 'score') {
      check(teamId, 'Team slot not found. Use `/egt staff review`.');
      const place = o.getInteger('placement', true);
      const elims = o.getInteger('eliminations', true);
      check(place <= g.teams.length && (place > 0 || elims === 0), 'Check placement and eliminations; a DNP cannot have eliminations.');
      m.scores[teamId] = { place, elims, penalty: o.getInteger('penalty') ?? 0, proof, reviewed: true };
      (r.audit ??= []).push({ action: 'entered or corrected score', match: id, time: now });
      return `Verified score saved for \`${id}\`, team slot ${o.getInteger('slot')}.`;
    }
    check(sub === 'finalize-match', 'Unknown staff command.');
    finalizeMatch(m, g, s, o.getBoolean('missing_is_dnp'));
    return `\`${id}\` finalized. Use \`/egt round finalize\` after all matches in this round are final.`;
  });
}
