'use strict';

const {
  Client,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require('discord.js');

const EPHEMERAL = 64; // only the person who clicked sees the reply
const DAY = 24 * 3600e3;
const COLORS = { main: 0x6e5aff, ok: 0x4ade80, warn: 0xfbbf24, bad: 0xf87171 };

// ---------------------------------------------------------------------------------------------
// slash command definitions
// ---------------------------------------------------------------------------------------------
function buildCommands() {
  const keyOption = (o) => o.setName('key').setDescription('The key (NOVA-XXXX-XXXX-XXXX-XXXX)').setRequired(true);
  return [
    new SlashCommandBuilder().setName('getkey').setDescription('Get your free key'),
    new SlashCommandBuilder().setName('mykey').setDescription('Show your key and how long it is still valid'),
    new SlashCommandBuilder()
      .setName('resethwid')
      .setDescription('Unlock your key from your old device so you can use it on a new one'),
    new SlashCommandBuilder()
      .setName('redeem')
      .setDescription('Link a key you received from staff to your account')
      .addStringOption(keyOption),
    new SlashCommandBuilder()
      .setName('admin')
      .setDescription('Key management (staff only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((s) =>
        s
          .setName('genkey')
          .setDescription('Create one or more keys')
          .addIntegerOption((o) => o.setName('count').setDescription('How many (1-50)').setMinValue(1).setMaxValue(50))
          .addStringOption((o) =>
            o
              .setName('type')
              .setDescription('Key type (default premium)')
              .addChoices(
                { name: 'Premium (lasts the hours you pick)', value: 'premium' },
                { name: 'Lifetime (never expires)', value: 'lifetime' },
                { name: 'Free', value: 'free' },
              ),
          )
          .addNumberOption((o) =>
            o.setName('hours').setDescription('How long the key lasts (ignored for lifetime)').setMinValue(1),
          )
          .addBooleanOption((o) =>
            o.setName('start_on_first_use').setDescription('Start the timer the first time the key is used (default yes)'),
          )
          .addUserOption((o) => o.setName('owner').setDescription('Give the key to this member'))
          .addStringOption((o) => o.setName('note').setDescription('A note for yourself, for example who bought it')),
      )
      .addSubcommand((s) =>
        s
          .setName('revoke')
          .setDescription('Disable a key')
          .addStringOption(keyOption)
          .addStringOption((o) => o.setName('reason').setDescription('Shown to the user')),
      )
      .addSubcommand((s) => s.setName('unrevoke').setDescription('Enable a revoked key again').addStringOption(keyOption))
      .addSubcommand((s) => s.setName('deletekey').setDescription('Delete a key completely').addStringOption(keyOption))
      .addSubcommand((s) =>
        s
          .setName('extend')
          .setDescription('Add time to a key')
          .addStringOption(keyOption)
          .addNumberOption((o) => o.setName('hours').setDescription('Hours to add').setRequired(true).setMinValue(1)),
      )
      .addSubcommand((s) => s.setName('wipehwid').setDescription('Unlock a key from its device').addStringOption(keyOption))
      .addSubcommand((s) =>
        s
          .setName('blacklist')
          .setDescription('Block a member from using any of their keys')
          .addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true))
          .addStringOption((o) => o.setName('reason').setDescription('Why')),
      )
      .addSubcommand((s) =>
        s
          .setName('unblacklist')
          .setDescription('Remove a blacklist')
          .addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true)),
      )
      .addSubcommand((s) =>
        s
          .setName('lookup')
          .setDescription('Show everything about a key or a member')
          .addStringOption((o) => o.setName('key').setDescription('A key'))
          .addUserOption((o) => o.setName('user').setDescription('A member')),
      )
      .addSubcommand((s) => s.setName('stats').setDescription('Numbers about all keys'))
      .addSubcommand((s) => s.setName('panel').setDescription('Post the key panel (buttons) in this channel')),
  ];
}

async function registerCommands(cfg) {
  const rest = new REST({ version: '10' }).setToken(cfg.token);
  const body = buildCommands().map((c) => c.toJSON());
  if (cfg.guildId) {
    await rest.put(Routes.applicationGuildCommands(cfg.clientId, cfg.guildId), { body });
    console.log(`[bot] registered ${body.length} commands in your server`);
  } else {
    await rest.put(Routes.applicationCommands(cfg.clientId), { body });
    console.log(`[bot] registered ${body.length} global commands (can take up to an hour to appear)`);
  }
}

// ---------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------
const stamp = (ms, style = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const code = (text) => `\`\`\`${text}\`\`\``;
const embed = (color, title, description) => new EmbedBuilder().setColor(color).setTitle(title).setDescription(description || null);

function describeExpiry(rec) {
  if (rec.durationMs === null) return 'Never (lifetime)';
  if (rec.expiresAt === null) return `Starts when first used (${Math.round(rec.durationMs / 3600e3)}h)`;
  return `${stamp(rec.expiresAt, 'f')} (${stamp(rec.expiresAt)})`;
}

function statusOf(keys, rec) {
  if (rec.revoked) return `Revoked${rec.revokedReason ? `: ${rec.revokedReason}` : ''}`;
  if (!keys.isActive(rec)) return 'Expired';
  return 'Active';
}

function keyEmbed(keys, rec, title) {
  return new EmbedBuilder()
    .setColor(keys.isActive(rec) ? COLORS.main : COLORS.bad)
    .setTitle(title)
    .setDescription(code(rec.key))
    .addFields(
      { name: 'Status', value: statusOf(keys, rec), inline: true },
      { name: 'Type', value: rec.type, inline: true },
      { name: 'Device', value: rec.hwid ? 'Locked to 1 device' : 'Not locked yet', inline: true },
      { name: 'Expires', value: describeExpiry(rec) },
    );
}

function howTo(cfg) {
  const url = cfg.publicUrl ? `${cfg.publicUrl}/api` : 'https://YOUR-SERVER/api';
  return [
    '1. Run the script. A key window opens.',
    '2. Paste your key and press **Verify key**.',
    '',
    'Script owners: set the key server in your script:',
    code(`Library.KeySystem({ Api = "${url}" })`),
  ].join('\n');
}

function isStaff(interaction, cfg) {
  if (interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) return true;
  const roles = interaction.member && interaction.member.roles;
  const ids = Array.isArray(roles) ? roles : roles && roles.cache ? [...roles.cache.keys()] : [];
  return ids.some((id) => cfg.adminRoleIds.includes(id));
}

// ---------------------------------------------------------------------------------------------
// what members can do (shared by the slash commands and the panel buttons)
// ---------------------------------------------------------------------------------------------
function memberActions({ keys, cfg }) {
  return {
    getkey(user) {
      const ageDays = (Date.now() - user.createdTimestamp) / DAY;
      if (ageDays < cfg.minAccountAgeDays) {
        return {
          embeds: [
            embed(COLORS.bad, 'Account too new', `Your Discord account has to be at least ${cfg.minAccountAgeDays} days old to get a free key.`),
          ],
        };
      }
      const res = keys.issueFreeKey(user.id);
      if (!res.ok) {
        const when = res.retryAt ? ` Try again ${stamp(res.retryAt)}.` : '';
        return { embeds: [embed(COLORS.warn, "Can't give you a key", res.message + when)] };
      }
      const title = res.existing ? 'You already have an active key' : 'Here is your key';
      return {
        embeds: [keyEmbed(keys, res.record, title), embed(COLORS.main, 'How to use it', howTo(cfg))],
      };
    },

    mykey(user) {
      const rec = keys.activeKeyOf(user.id) || keys.keysOf(user.id)[0];
      if (!rec) return { embeds: [embed(COLORS.warn, 'No key yet', 'Use **/getkey** to get one.')] };
      return { embeds: [keyEmbed(keys, rec, 'Your key')] };
    },

    resethwid(user) {
      const res = keys.resetHwid(user.id);
      if (!res.ok) {
        const when = res.retryAt ? ` Try again ${stamp(res.retryAt)}.` : '';
        return { embeds: [embed(COLORS.warn, 'Could not reset', res.message + when)] };
      }
      return {
        embeds: [embed(COLORS.ok, 'Device unlocked', 'Your key is free again. It locks to the next device that uses it.')],
      };
    },

    redeem(user, rawKey) {
      const res = keys.redeem(user.id, rawKey);
      if (!res.ok) return { embeds: [embed(COLORS.bad, 'Could not redeem', res.message)] };
      return { embeds: [keyEmbed(keys, res.record, 'Key linked to your account')] };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// staff commands
// ---------------------------------------------------------------------------------------------
function staffActions({ keys, cfg, audit }) {
  const fail = (message) => ({ embeds: [embed(COLORS.bad, 'Error', message)] });
  return {
    genkey(i) {
      const count = i.options.getInteger('count') || 1;
      const type = i.options.getString('type') || 'premium';
      const hours = i.options.getNumber('hours');
      const startOnFirstUse = i.options.getBoolean('start_on_first_use');
      const owner = i.options.getUser('owner');
      const note = i.options.getString('note') || '';
      if (type !== 'lifetime' && !hours) return fail('Pick how many **hours** the key lasts, or choose type **Lifetime**.');
      const made = [];
      for (let n = 0; n < count; n += 1) {
        made.push(
          keys.createKey({
            type,
            ownerId: owner ? owner.id : null,
            createdBy: i.user.id,
            hours: type === 'lifetime' ? null : hours,
            startOnFirstUse: startOnFirstUse === null ? true : startOnFirstUse,
            note,
          }),
        );
      }
      audit(`${i.user.tag} created ${count} ${type} key(s)${owner ? ` for ${owner.tag}` : ''}${note ? ` (${note})` : ''}`);
      const lifetime = type === 'lifetime';
      return {
        embeds: [
          embed(COLORS.ok, `Created ${count} key${count === 1 ? '' : 's'}`, code(made.map((k) => k.key).join('\n'))).addFields({
            name: 'Details',
            value: `${type}${lifetime ? '' : `, ${hours}h`}${!lifetime && (startOnFirstUse === null || startOnFirstUse) ? ' (timer starts at first use)' : ''}${owner ? `\nOwner: <@${owner.id}>` : ''}`,
          }),
        ],
      };
    },

    revoke(i) {
      const res = keys.revoke(i.options.getString('key'), i.options.getString('reason'));
      if (!res.ok) return fail(res.message);
      audit(`${i.user.tag} revoked ${res.record.key}`);
      return { embeds: [keyEmbed(keys, res.record, 'Key revoked')] };
    },

    unrevoke(i) {
      const res = keys.unrevoke(i.options.getString('key'));
      if (!res.ok) return fail(res.message);
      audit(`${i.user.tag} un-revoked ${res.record.key}`);
      return { embeds: [keyEmbed(keys, res.record, 'Key enabled again')] };
    },

    deletekey(i) {
      const res = keys.deleteKey(i.options.getString('key'));
      if (!res.ok) return fail(res.message);
      audit(`${i.user.tag} deleted ${res.record.key}`);
      return { embeds: [embed(COLORS.ok, 'Key deleted', code(res.record.key))] };
    },

    extend(i) {
      const res = keys.extend(i.options.getString('key'), i.options.getNumber('hours'));
      if (!res.ok) return fail(res.message);
      audit(`${i.user.tag} added ${i.options.getNumber('hours')}h to ${res.record.key}`);
      return { embeds: [keyEmbed(keys, res.record, 'Time added')] };
    },

    wipehwid(i) {
      const res = keys.wipeHwid(i.options.getString('key'));
      if (!res.ok) return fail(res.message);
      audit(`${i.user.tag} unlocked the device of ${res.record.key}`);
      return { embeds: [keyEmbed(keys, res.record, 'Device unlocked')] };
    },

    blacklist(i) {
      const user = i.options.getUser('user');
      keys.blacklist(user.id, i.options.getString('reason'));
      audit(`${i.user.tag} blacklisted ${user.tag}`);
      return { embeds: [embed(COLORS.ok, 'Blacklisted', `<@${user.id}> can no longer use their keys.`)] };
    },

    unblacklist(i) {
      const user = i.options.getUser('user');
      keys.unblacklist(user.id);
      audit(`${i.user.tag} removed the blacklist of ${user.tag}`);
      return { embeds: [embed(COLORS.ok, 'Blacklist removed', `<@${user.id}> can use their keys again.`)] };
    },

    lookup(i) {
      const rawKey = i.options.getString('key');
      const user = i.options.getUser('user');
      if (rawKey) {
        const rec = keys.getKey(rawKey);
        if (!rec) return fail('That key does not exist.');
        const e = keyEmbed(keys, rec, 'Key info').addFields(
          { name: 'Owner', value: rec.ownerId ? `<@${rec.ownerId}>` : 'Nobody', inline: true },
          { name: 'Created', value: stamp(rec.createdAt), inline: true },
          { name: 'Uses', value: String(rec.uses), inline: true },
          { name: 'Last used', value: rec.lastUsedAt ? stamp(rec.lastUsedAt) : 'Never', inline: true },
        );
        if (rec.note) e.addFields({ name: 'Note', value: rec.note });
        return { embeds: [e] };
      }
      if (user) {
        const u = keys.user(user.id);
        const owned = keys.keysOf(user.id);
        const lines = owned.slice(0, 10).map((k) => `\`${k.key}\` - ${statusOf(keys, k)} (${k.type})`);
        return {
          embeds: [
            embed(COLORS.main, `Member info - ${user.tag}`, lines.length ? lines.join('\n') : 'No keys').addFields(
              { name: 'Blacklisted', value: u.blacklisted ? `Yes${u.reason ? `: ${u.reason}` : ''}` : 'No', inline: true },
              { name: 'Keys made', value: String(owned.length), inline: true },
            ),
          ],
        };
      }
      return fail('Give me a **key** or a **user** to look up.');
    },

    stats() {
      const s = keys.stats();
      return {
        embeds: [
          embed(COLORS.main, 'Key statistics').addFields(
            { name: 'Keys', value: `${s.total} total\n${s.active} active\n${s.expired} expired\n${s.revoked} revoked\n${s.lifetime} lifetime`, inline: true },
            { name: 'People', value: `${s.users} members\n${s.blacklisted} blacklisted\n${s.locked} keys locked to a device`, inline: true },
            { name: 'Checks', value: `${s.checksOk} accepted\n${s.checksFailed} rejected`, inline: true },
          ),
        ],
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// the panel (embed with buttons)
// ---------------------------------------------------------------------------------------------
function panelMessage(cfg) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('nk:get').setLabel('Get key').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('nk:my').setLabel('My key').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('nk:reset').setLabel('Reset device').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('nk:how').setLabel('How to use').setStyle(ButtonStyle.Secondary),
  );
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(COLORS.main)
        .setTitle('Nova UI keys')
        .setDescription(
          [
            'Press **Get key** to receive your key. Only you can see it.',
            `Free keys last **${cfg.freeKeyHours} hours**. A key works on **one device** - use **Reset device** to move it.`,
          ].join('\n'),
        ),
    ],
    components: [row],
  };
}

// ---------------------------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------------------------
async function startBot({ keys, cfg }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  async function audit(text) {
    console.log(`[audit] ${text}`);
    if (!cfg.logChannelId) return;
    try {
      const channel = await client.channels.fetch(cfg.logChannelId);
      if (channel) await channel.send({ embeds: [embed(COLORS.main, 'Key log', text)] });
    } catch (err) {
      console.error('[bot] could not write to the log channel:', err.message);
    }
  }

  const member = memberActions({ keys, cfg });
  const staff = staffActions({ keys, cfg, audit });

  async function onCommand(i) {
    if (i.commandName === 'getkey') return i.reply({ ...member.getkey(i.user), flags: EPHEMERAL });
    if (i.commandName === 'mykey') return i.reply({ ...member.mykey(i.user), flags: EPHEMERAL });
    if (i.commandName === 'resethwid') return i.reply({ ...member.resethwid(i.user), flags: EPHEMERAL });
    if (i.commandName === 'redeem') return i.reply({ ...member.redeem(i.user, i.options.getString('key')), flags: EPHEMERAL });

    if (i.commandName === 'admin') {
      if (!isStaff(i, cfg)) {
        return i.reply({ embeds: [embed(COLORS.bad, 'Staff only', 'You are not allowed to use this.')], flags: EPHEMERAL });
      }
      const sub = i.options.getSubcommand();
      if (sub === 'panel') {
        if (!i.channel) {
          return i.reply({ content: 'I can not post in this channel - check my permissions.', flags: EPHEMERAL });
        }
        await i.channel.send(panelMessage(cfg));
        return i.reply({ content: 'Panel posted.', flags: EPHEMERAL });
      }
      const handler = staff[sub];
      if (!handler) return i.reply({ content: 'Unknown command.', flags: EPHEMERAL });
      return i.reply({ ...handler(i), flags: EPHEMERAL });
    }
    return undefined;
  }

  async function onButton(i) {
    if (i.customId === 'nk:get') return i.reply({ ...member.getkey(i.user), flags: EPHEMERAL });
    if (i.customId === 'nk:my') return i.reply({ ...member.mykey(i.user), flags: EPHEMERAL });
    if (i.customId === 'nk:reset') return i.reply({ ...member.resethwid(i.user), flags: EPHEMERAL });
    if (i.customId === 'nk:how') {
      return i.reply({ embeds: [embed(COLORS.main, 'How to use your key', howTo(cfg))], flags: EPHEMERAL });
    }
    return undefined;
  }

  client.on(Events.InteractionCreate, async (i) => {
    try {
      if (i.isChatInputCommand()) await onCommand(i);
      else if (i.isButton() && i.customId.startsWith('nk:')) await onButton(i);
    } catch (err) {
      console.error('[bot] interaction error:', err);
      const message = { content: 'Something went wrong, please try again.', flags: EPHEMERAL };
      try {
        if (i.deferred || i.replied) await i.followUp(message);
        else await i.reply(message);
      } catch {
        /* nothing more we can do */
      }
    }
  });

  client.once(Events.ClientReady || 'ready', (c) => console.log(`[bot] logged in as ${c.user.tag}`));

  await registerCommands(cfg);
  await client.login(cfg.token);
  return client;
}

module.exports = { startBot, buildCommands };
