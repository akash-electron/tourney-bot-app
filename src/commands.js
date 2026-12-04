import { ApplicationIntegrationType, InteractionContextType, SlashCommandBuilder } from 'discord.js';

export const COMMAND_NAME = 'egt';

const str = (key, desc, max = 80, required = true, choices) => ['String', key, desc, required, o => {
  o.setMaxLength(max);
  if (choices) o.addChoices(...choices.map(value => ({ name: value, value })));
}];
const int = (key, desc, min, max, required = true) => ['Integer', key, desc, required, o => o.setMinValue(min).setMaxValue(max)];
const bool = (key, desc, required = true) => ['Boolean', key, desc, required];
const role = (key, desc) => ['Role', key, desc, true];
const user = (key, desc, required = true) => ['User', key, desc, required];
const attachment = (key, desc) => ['Attachment', key, desc, true];
const number = int('number', 'Round number, starting at 1', 1, 12);
const match = str('match', 'Match ID, e.g. r1-g1-m1', 32);
const slot = int('slot', 'Team number from /egt staff review', 1, 25);
const elims = int('eliminations', 'Total team eliminations', 0, 150);
const teamName = str('name', 'Team name', 45);

function addSubcommands(cmd, subs) {
  for (const [key, text, ...options] of subs) {
    cmd.addSubcommand(sub => {
      sub.setName(key).setDescription(text);
      for (const [kind, id, detail, required, customize] of options) {
        sub[`add${kind}Option`](o => {
          o.setName(id).setDescription(detail).setRequired(required);
          customize?.(o);
          return o;
        });
      }
      return sub;
    });
  }
  return cmd;
}

const root = new SlashCommandBuilder().setName(COMMAND_NAME).setDescription('Run or join a BGMI tournament')
  .setContexts(InteractionContextType.Guild).setIntegrationTypes(ApplicationIntegrationType.GuildInstall);

function addGroup(name, description, subs) {
  root.addSubcommandGroup(group => addSubcommands(group.setName(name).setDescription(description), subs));
}

addSubcommands(root, [
    ['setup', 'Create or edit the tournament before registration closes',
      str('name', 'Tournament name', 80), str('opens', 'Registration opens YYYY-MM-DD HH:MM IST', 16),
      str('closes', 'Registration closes YYYY-MM-DD HH:MM IST', 16), int('rounds', 'Number of rounds', 1, 12),
      role('staff_role', 'Dedicated role allowed to manage lobbies and scores'),
      int('cap', 'Optional team registration cap; 0 means no cap', 0, 12000, false),
      int('squad_min', 'Minimum players per squad (default 4)', 1, 6, false),
      int('squad_max', 'Maximum players per squad, including substitutes (default 4)', 1, 6, false)],
    ['help', 'Show step-by-step guidance for your tournament role'], ['status', 'Check dates and active rounds'],
    ['invite', 'Get the official Discord install link'], ['privacy', 'See data use, deletion, terms, and support'],
    ['data-delete', 'Delete your own tournament data', bool('confirm', 'Confirm deletion and withdrawal from the event')],
    ['reset', 'Remove this server’s tournament data and managed channels', bool('confirm', 'Confirm that all tournament data will be lost')],
]);

addGroup('round', 'Configure, schedule, and advance BGMI rounds (Manage Server)', [
    ['configure', 'Set round rules and automatic scheduling inputs', number,
      str('name', 'Round name', 60), str('first', 'First day and daily start time YYYY-MM-DD HH:MM IST', 16),
      int('group_size', 'Maximum teams in a group', 1, 25), int('games', 'Matches each group plays', 1, 20),
      int('daily', 'Maximum matches per IST day across all groups', 1, 144),
      int('gap', 'Minimum minutes between room starts', 1, 360),
      int('lead', 'Post room details this many minutes before each match', 1, 180),
      int('qualifiers', 'Number of qualifiers (0 for the final round)', 0, 12000),
      int('recovery', 'Minutes between starts in the same group (default 45)', 1, 720, false),
      str('qualify_by', 'Qualify per group or across the field (default group)', 7, false, ['group', 'overall']),
      str('placement_points', 'Comma-separated first-place, second-place, etc. points', 110, false),
      int('elim_points', 'Points per elimination (default 1)', 0, 50, false),
      str('tiebreak', 'Tiebreak priority (default wins, then eliminations)', 8, false, ['wins', 'elims'])],
    ['draft', 'Create or rebuild the draft schedule and group assignments', number],
    ['scoring', 'Update scoring and qualifiers until the round’s first match', number,
      str('placement_points', 'Comma-separated first-place, second-place, etc. points', 110, false),
      int('elim_points', 'Points per elimination', 0, 50, false),
      str('tiebreak', 'Tiebreak priority', 8, false, ['wins', 'elims']),
      int('qualifiers', 'Number of qualifiers (0 for the final round)', 0, 12000, false),
      str('qualify_by', 'Qualify per group or across the field', 7, false, ['group', 'overall'])],
    ['preview', 'Download the staff-only draft or published schedule CSV', number],
    ['swap', 'Swap two teams between draft groups', number, int('group_a', 'First group number', 1, 12000),
      int('slot_a', 'Team number within that group', 1, 25), int('group_b', 'Second group number', 1, 12000),
      int('slot_b', 'Team number within that group', 1, 25)],
    ['publish', 'Publish this round and enable scheduled delivery', number],
    ['move', 'Change a future match time (IST) before it starts', match, str('start', 'New start YYYY-MM-DD HH:MM IST', 16),
      str('release', 'Optional ID/password release YYYY-MM-DD HH:MM IST', 16, false)],
    ['finalize', 'Publish standings and draft the next round after all matches are final', number],
    ['reopen', 'Reopen a final round only if the next round has not been published', number,
      bool('confirm', 'Confirm re-review and invalidate an existing next-round draft')],
]);

addGroup('roster', 'Manage registered teams and captains from the private staff channel', [
    ['save', 'Add a team or replace the entire roster for an existing name', teamName,
      user('captain', 'Server member who can submit this team’s results'),
      bool('consent', 'Everyone listed agreed to participate and share their listed data'),
      ...[2, 3, 4, 5, 6].map(n => user(`player_${n}`, `Player ${n} (optional)`, false)),
      str('bgmi_ids', 'Optional: comma-separated numeric IDs, captain first, then selected players in order', 135, false)],
    ['view', 'Look up a roster privately by team name or captain', str('name', 'Registered team name', 45, false),
      user('captain', 'Registered captain', false)],
    ['remove', 'Remove a team before registration closes', teamName, bool('confirm', 'Confirm removal of this team')],
]);

addGroup('room', 'Prepare and deliver BGMI room details from the private staff channel', [
    ['next', 'List upcoming rooms and their delivery status'],
    ['upload', 'Read room ID/password from a screenshot for staff confirmation', match,
      attachment('screenshot', 'PNG or JPEG of the BGMI custom room, not account credentials')],
    ['set', 'Manually confirm match room details', match, str('room_id', 'Numeric BGMI custom-room ID', 16),
      str('room_password', 'Temporary BGMI custom-room join code, never an account password', 32)],
    ['confirm', 'Confirm an OCR preview (check the values first)', match],
    ['retry', 'Retry a delivery that staff verified did not reach the group', match,
      bool('verified_missing', 'I checked that the room details did not already appear in the group')],
]);

addGroup('staff', 'Review match submissions and finalize results from the staff channel', [
    ['review', 'List submitted scores and team numbers', match],
    ['health', 'Check for overdue rooms and uncertain deliveries'],
    ['proof', 'View a team’s screenshot proof privately', match, slot],
    ['score', 'Enter a verified score, correction, or did-not-play', match, slot,
      int('placement', 'Placement (0 for did not play)', 0, 25), elims,
      int('penalty', 'Points deducted', 0, 1000, false)],
    ['finalize-match', 'Approve this match’s scores and lock submissions', match,
      bool('missing_is_dnp', 'Explicitly mark all missing teams as did not play', false)],
    ['reopen-match', 'Reopen a finalized match before the round is finalized', match],
]);

export const commands = [root.toJSON()];
