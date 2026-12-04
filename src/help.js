import { PermissionFlagsBits } from 'discord.js';
import { hasStaffRole } from './staff.js';

const ADMIN = [
  '**Tournament admin · requires Manage Server**',
  ['**1. Set up and configure**',
    '• `/egt setup` — Set registration dates, staff role, team cap, and squad size. If you can’t see `#send-idpass`, assign yourself the staff role.',
    '• `/egt round configure` — Set groups, match times, scoring, and who qualifies. Use `YYYY-MM-DD HH:MM` in IST. Use `qualifiers: 0` for the final.',
    'Example: a first start at `18:00` with `daily: 20`, `gap: 10`, and `lead: 5` gives up to 20 matches per day, 10 minutes apart, with room details posted 5 minutes before each start.'].join('\n'),
  ['**2. Check and publish after registration closes**',
    '• `/egt round preview` — Download the schedule and group lists.',
    '• `/egt round draft` — Build or rebuild the draft; `/egt round swap` switches two teams before publishing.',
    '• `/egt round publish` — Approve the schedule. The bot posts it in private group channels near match time.'].join('\n'),
  ['**3. Make changes and advance**',
    '• `/egt round move` — Change an upcoming match or its room release time.',
    '• `/egt round scoring` — Change scoring or qualification before the first match starts.',
    '• `/egt round finalize` — Post standings and draft the next configured round after staff finalize every match.',
    '• `/egt round reopen` — Reopen a round during its dispute window, before the next round is published.'].join('\n'),
  '**Install or clear an event:** `/egt invite` gets the install link. `/egt reset` deletes this event and its managed channels.',
];

const STAFF = [
  ['**1. Register teams**',
    '• `/egt roster save` — Link the captain and players before registration closes. Add only people who agreed. Saving the same name replaces the roster. Teams must meet the minimum squad size to get a group.',
    '• `/egt roster view` — Look up a team and its players by team name or captain.',
    '• `/egt roster remove` — Withdraw a team before registration closes.'].join('\n'),
  ['**2. Prepare rooms** · `r1-g2-m1` means Round 1, Group 2, Match 1',
    '• `/egt room next` — See upcoming matches and which rooms need details.',
    '• `/egt room upload` → `/egt room confirm` — Upload a BGMI room screenshot, check the preview, and confirm. The bot posts the details on schedule.',
    '• `/egt room set` — Enter the room ID and password manually.',
    '• `/egt staff health` — Check for overdue or uncertain deliveries. Use `/egt room retry` only after checking the group channel for the original post.'].join('\n'),
  ['**3. Review and lock scores**',
    '• `/egt staff review` — Find each team’s slot, captain, and submitted score.',
    '• `/egt staff proof` — Open a screenshot by match ID and team slot.',
    '• `/egt staff score` — Enter or correct placement, finishes, and penalties. `placement: 0` means Did Not Play (DNP).',
    '• `/egt staff finalize-match` — Approve and lock scores. Use `missing_is_dnp: true` only after checking missing teams.',
    '• `/egt staff reopen-match` — Unlock a match for corrections while its round is open.'].join('\n'),
];

const PARTICIPANTS = [
  '**Players and captains**',
  'No player slash commands are needed. Staff register your team. Look in your private group channel for the schedule and room details.',
  'After the match, the captain clicks **Submit result** (or **Submit Match 1**, etc.), enters **Position** and **Total finishes**, and attaches one screenshot. The bot finds the team from the captain’s Discord account. Staff verify the result.',
  '`/egt status` shows the event status. `/egt privacy` and `/egt data-delete` are available for data requests.',
];

export function helpPages(interaction, event) {
  const manager = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
  const staff = hasStaffRole(interaction, event?.staffRole);
  const pages = [];
  if (manager) pages.push(ADMIN.join('\n\n'));
  if (manager || staff) {
    const channel = event?.staffChannel && !event.resetting ? `<#${event.staffChannel}>` : '`#send-idpass` (created by `/egt setup`)';
    pages.push([`**Tournament staff · use ${channel}**`, ...STAFF].join('\n\n'));
  }
  pages.push(PARTICIPANTS.join('\n\n'));
  return pages;
}
