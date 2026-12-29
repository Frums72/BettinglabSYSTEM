const { EmbedBuilder, ButtonBuilder, ActionRowBuilder, ButtonStyle, PermissionFlagsBits } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");

const TEAM_ROLE = "963870711678640188";
const BTN_PREFIX = "giveaway_draw";

// Laufende Giveaways (messageId -> { channelId, end }). Wird beim Start aus den Nachrichten neu aufgebaut.
const tracked = new Map();
const drawing = new Set();

function formatDuration(minutes) {
  const days = Math.floor(minutes / 60 / 24);
  const hours = Math.floor((minutes / 60) % 24);
  const mins = minutes % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}min`);
  return parts.join(" ") || "0min";
}

// Alle Infos stecken im Button -> übersteht Neustarts
function buildId(end, roleId, minLevel, creatorId) {
  return [BTN_PREFIX, end, roleId || 0, minLevel || 0, creatorId].join("|");
}
function parseId(id) {
  const [, end, role, lvl, creator] = id.split("|");
  return { end: Number(end), roleId: role === "0" ? null : role, minLevel: Number(lvl) || 0, creatorId: creator };
}
function findDrawButton(message) {
  for (const row of message.components || []) {
    for (const c of row.components || []) {
      if (c.customId && c.customId.startsWith(BTN_PREFIX)) return c.customId;
    }
  }
  return null;
}
function parsePrize(prizeRaw) {
  const m = prizeRaw.match(/^(\d+)\s*(coins?)?$/i);
  return m ? { isCoins: true, coinAmount: parseInt(m[1]) } : { isCoins: false, coinAmount: 0 };
}
function prizeFromEmbed(message) {
  const f = message.embeds?.[0]?.fields?.find(x => x.name.includes("Gewinn"));
  return f ? f.value.replace(/\*\*/g, "").replace(/\s*🪙/g, "").trim() : "?";
}

async function startGiveaway(i) {
  if (!i.member.roles.cache.has(TEAM_ROLE)) {
    return i.reply({ content: "❌ Nur Team-Mitglieder können Giveaways starten!", flags: 64 });
  }

  const channel = i.options.getChannel("channel") || i.channel;
  const prize = i.options.getString("gewinn").trim();
  const durationMinutes = i.options.getInteger("dauer") ?? 60;
  const role = i.options.getRole("rolle");
  const minLevel = i.options.getInteger("mindest_level") ?? 0;

  if (!channel || !channel.isTextBased()) {
    return i.reply({ content: "❌ Der Channel muss ein Text-Channel sein!", flags: 64 });
  }
  if (durationMinutes <= 0) {
    return i.reply({ content: "❌ Die Dauer muss mindestens 1 Minute betragen!", flags: 64 });
  }

  const { isCoins, coinAmount } = parsePrize(prize);
  const prizeText = isCoins ? `**${coinAmount} Coins** 🪙` : `**${prize}**`;
  const end = Date.now() + durationMinutes * 60 * 1000;
  const endSec = Math.floor(end / 1000);

  const conditions = [];
  if (role) conditions.push(`🎭 Rolle: ${role}`);
  if (minLevel > 0) conditions.push(`📊 Mindestens Level **${minLevel}**`);

  let desc = `**Teilnehmen:** Reagiere mit ✅ auf diese Nachricht!\n`;
  if (conditions.length) desc += `\n**Bedingungen:**\n${conditions.join("\n")}\nReaktionen ohne Erfüllung der Bedingungen zählen nicht.\n`;
  desc += `\nℹ️ *Der graue Button unten ist nur für das Team – du musst ihn nicht klicken.*`;

  const embed = new EmbedBuilder()
    .setColor(0xE74C3C)
    .setTitle("🎁 GIVEAWAY")
    .setDescription(desc)
    .addFields(
      { name: "🎁 Gewinn", value: prizeText, inline: true },
      { name: "⏰ Endet", value: `<t:${endSec}:R>\n<t:${endSec}:F>`, inline: true }
    )
    .setFooter({ text: `Gestartet von ${i.user.username}` })
    .setTimestamp();

  const btn = new ButtonBuilder()
    .setCustomId(buildId(end, role?.id, minLevel, i.user.id))
    .setLabel("🔒 Nur Team: Sofort ziehen")
    .setStyle(ButtonStyle.Secondary);

  const msg = await channel.send({ embeds: [embed], components: [new ActionRowBuilder().addComponents(btn)] });
  await msg.react("✅");

  tracked.set(msg.id, { channelId: channel.id, end });

  log(i.client, "SUCCESS", "Giveaway", `Channel: ${channel.name}\nGewinn: ${prize}\nDauer: ${formatDuration(durationMinutes)}${conditions.length ? `\nBedingungen: ${[role ? "Rolle " + role.name : null, minLevel > 0 ? "Level " + minLevel : null].filter(Boolean).join(", ")}` : ""}\nVon: ${i.user.tag}`, i.user);
  return i.reply({ content: `✅ Giveaway in ${channel} gestartet! Endet in ${formatDuration(durationMinutes)}`, flags: 64 });
}

// Alle Reaktions-User holen (Discord liefert max. 100 pro Anfrage)
async function fetchAllReactionUsers(reaction) {
  const all = [];
  let after;
  while (true) {
    const batch = await reaction.users.fetch({ limit: 100, after });
    if (batch.size === 0) break;
    all.push(...batch.values());
    after = batch.last().id;
    if (batch.size < 100) break;
  }
  return all;
}

async function endWithText(message, text) {
  const e = new EmbedBuilder().setColor(0xED4245).setTitle("🎁 GIVEAWAY BEENDET").setDescription(text).setTimestamp();
  await message.edit({ embeds: [e], components: [] });
}

async function drawWinner(client, channelId, messageId, drawnBy = null) {
  if (drawing.has(messageId)) return false;
  drawing.add(messageId);

  try {
    const channel = await client.channels.fetch(channelId);
    const message = await channel.messages.fetch({ message: messageId, force: true });

    const btnId = findDrawButton(message);
    if (!btnId) { tracked.delete(messageId); return false; } // schon beendet
    const cfg = parseId(btnId);
    const prizeRaw = prizeFromEmbed(message);
    const { isCoins, coinAmount } = parsePrize(prizeRaw.replace(/\s*Coins$/i, ""));
    const prizeText = isCoins ? `**${coinAmount} Coins** 🪙` : `**${prizeRaw}**`;

    const reaction = message.reactions.cache.get("✅");
    const users = reaction ? (await fetchAllReactionUsers(reaction)).filter(u => !u.bot) : [];

    // Bedingungen prüfen
    const valid = [];
    for (const u of users) {
      const member = await message.guild.members.fetch(u.id).catch(() => null);
      if (!member) continue;
      if (cfg.roleId && !member.roles.cache.has(cfg.roleId)) continue;
      if (cfg.minLevel > 0) {
        const { data: lvl } = await supabase.from("levels").select("level").eq("user_id", u.id).maybeSingle();
        if ((lvl?.level || 0) < cfg.minLevel) continue;
      }
      valid.push(u);
    }

    if (valid.length === 0) {
      await endWithText(message, users.length ? "❌ Niemand hat die Bedingungen erfüllt!" : "❌ Niemand hat teilgenommen!");
      tracked.delete(messageId);
      return true;
    }

    const winner = valid[Math.floor(Math.random() * valid.length)];

    // Coins gutschreiben (legt den User an, falls er noch keinen Eintrag hat)
    if (isCoins) {
      const { data: lvl } = await supabase.from("levels").select("*").eq("user_id", winner.id).maybeSingle();
      if (lvl) {
        await supabase.from("levels").update({ coins: (lvl.coins || 0) + coinAmount }).eq("user_id", winner.id);
      } else {
        await supabase.from("levels").upsert({ user_id: winner.id, xp: 0, level: 0, coins: coinAmount, total_xp: 0, xp_boost: 0, xp_boost_until: null });
      }
    }

    const winEmbed = new EmbedBuilder()
      .setColor(0x57F287)
      .setTitle("🎁 GIVEAWAY BEENDET")
      .setDescription(`# 🎊 GEWINNER!\n\n**Gewinner:** ${winner}\n**Gewinn:** ${prizeText}\n\n**Gültige Teilnehmer:** ${valid.length}\n\nHerzlichen Glückwunsch! 🎉`)
      .setThumbnail(winner.displayAvatarURL())
      .setFooter({ text: drawnBy ? `Gezogen von ${drawnBy.username}` : "Automatisch gezogen" })
      .setTimestamp();

    await message.edit({ embeds: [winEmbed], components: [] });
    tracked.delete(messageId);

    // Ping im Channel, damit der Gewinner es mitbekommt
    await message.reply({ content: `🎉 Glückwunsch ${winner}! Du hast ${prizeText} gewonnen!${isCoins ? " Die Coins sind gutgeschrieben." : " Melde dich beim Team, um deinen Gewinn abzuholen."}` }).catch(() => {});

    await winner.send({
      embeds: [new EmbedBuilder().setColor(0x57F287).setTitle("🎊 DU HAST GEWONNEN!")
        .setDescription(`**Glückwunsch!**\n\nDu hast das Giveaway gewonnen!\n\n**Gewinn:** ${prizeText}${isCoins ? "\n\nDie Coins wurden deinem Account gutgeschrieben!" : "\n\nMelde dich beim Team um deinen Gewinn abzuholen!"}`)
        .setTimestamp()]
    }).catch(() => console.log(`⚠️ Konnte ${winner.tag} nicht per DM erreichen`));

    console.log(`✅ Giveaway-Gewinner: ${winner.tag}`);
    return true;
  } catch (e) {
    console.error("❌ Giveaway-Ziehung Fehler:", e);
    return false;
  } finally {
    drawing.delete(messageId);
  }
}

async function handleGiveawayDraw(i) {
  if (!i.member.roles.cache.has(TEAM_ROLE)) {
    return i.reply({ content: "❌ Dieser Button ist nur für das Team. Zum Teilnehmen reagiere einfach mit ✅ auf die Nachricht!", flags: 64 });
  }
  await i.deferReply({ flags: 64 });
  const ok = await drawWinner(i.client, i.channelId, i.message.id, i.user);
  return i.editReply(ok ? "✅ Gewinner wurde gezogen!" : "❌ Ziehung nicht möglich (Giveaway evtl. schon beendet).");
}

// Beim Start: laufende Giveaways aus den letzten Nachrichten wiederfinden + Timer starten
async function initGiveaways(client) {
  for (const guild of client.guilds.cache.values()) {
    const me = guild.members.me;
    for (const ch of guild.channels.cache.values()) {
      if (!ch.isTextBased() || ch.isThread() || !ch.messages) continue;
      if (me && !ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
      try {
        const msgs = await ch.messages.fetch({ limit: 25 });
        for (const m of msgs.values()) {
          if (m.author.id !== client.user.id) continue;
          const id = findDrawButton(m);
          if (id) tracked.set(m.id, { channelId: ch.id, end: parseId(id).end });
        }
      } catch (e) { /* Channel nicht lesbar */ }
    }
  }
  console.log(`🎁 ${tracked.size} laufende Giveaway(s) gefunden`);

  setInterval(() => {
    const now = Date.now();
    for (const [messageId, g] of tracked) {
      if (g.end <= now) drawWinner(client, g.channelId, messageId, null);
    }
  }, 20000);
}

module.exports = { startGiveaway, handleGiveawayDraw, initGiveaways, BTN_PREFIX };
