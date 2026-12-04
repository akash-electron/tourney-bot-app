import { ActionRowBuilder, ButtonBuilder, ButtonStyle, FileUploadBuilder, LabelBuilder, ModalBuilder, TextInputBuilder,
  TextInputStyle } from 'discord.js';
import { check } from './core.js';

const PREFIX = 'egt:result:';

export function parseResultId(customId) {
  if (!customId?.startsWith(PREFIX)) return null;
  const parts = /^([a-f0-9]{14}):(r\d+-g\d+-m\d+)$/.exec(customId.slice(PREFIX.length));
  return parts ? { key: parts[1], matchId: parts[2] } : null;
}

export function resultRows(key, matches) {
  const rows = [];
  for (const match of [...matches].sort((a, b) => a.game - b.game)) {
    const button = new ButtonBuilder().setCustomId(`${PREFIX}${key}:${match.id}`)
      .setStyle(ButtonStyle.Primary).setLabel(matches.length === 1 ? 'Submit result' : `Submit Match ${match.game}`);
    if (!rows.length || rows.at(-1).components.length >= 5) rows.push(new ActionRowBuilder());
    rows.at(-1).addComponents(button);
  }
  return rows;
}

export function resultModal(customId, matchId) {
  const number = (id, label, max) => new LabelBuilder().setLabel(label).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(max));
  const screenshot = new LabelBuilder().setLabel('Result screenshot').setDescription('PNG or JPEG; up to 5 MiB.')
    .setFileUploadComponent(new FileUploadBuilder().setCustomId('screenshot').setRequired(true).setMinValues(1).setMaxValues(1));
  return new ModalBuilder().setCustomId(customId).setTitle(`Submit result · ${matchId}`).addLabelComponents(
    number('position', 'Position (1 = first)', 2), number('finishes', 'Total finishes', 3), screenshot);
}

export function readResultFields(fields) {
  const position = fields.getTextInputValue('position').trim();
  const finishes = fields.getTextInputValue('finishes').trim();
  check(/^[1-9]\d?$/.test(position) && Number(position) <= 25, 'Enter a position from 1 to 25.');
  check(/^\d{1,3}$/.test(finishes) && Number(finishes) <= 150, 'Enter total finishes as a whole number from 0 to 150.');
  const attachment = fields.getUploadedFiles('screenshot')?.first();
  check(attachment, 'Attach one screenshot of the result.');
  return { place: Number(position), elims: Number(finishes), attachment };
}
