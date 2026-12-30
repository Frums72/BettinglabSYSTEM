const { EmbedBuilder, ButtonBuilder, ActionRowBuilder, ButtonStyle, PermissionFlagsBits } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");

const MAX_MINUTES = 60 * 24 * 60; // 60 Tage
const SCAN_PAGES = 10; // so viele 100er-Seiten je Channel werden nach einem Neustart durchsucht

const TEAM_ROLE = "963870711678640188";
const BTN_PREFIX = "giveaway_draw";

// Laufende Giveaways (messageId -> { channelId, end }). Wird beim Start aus den Nachrichten neu aufgebaut.
const tracked = new Map();
const drawing = new Set();
const recent = new Map(); // gerade gestartete Giveaways (gegen doppeltes Abschicken)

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
  const e = message.embeds?.[0];
  const f = e?.fields?.find(x => x.name.includes("Gewinn"));
  const text = f ? f.value : /\*\*Gewinn:\*\* (.+)/.exec(e?.description || "")?.[1];
  return text ? text.replace(/\*\*/g, "").replace(/\s*🪙/g, "").trim() : "?";
}
function prizeLabel(prizeRaw) {
  const { isCoins, coinAmount } = parsePrize(prizeRaw);
  return isCoins ? `**${coinAmount} Coins** 🪙` : `**${prizeRaw}**`;
}

// So sieht jedes laufende Giveaway aus
function buildMessage({ prize, end, roleId, minLevel, creatorId, footer, startedAt }) {
  const endSec = Math.floor(end / 1000);
  let desc = `# 🎉 GIVEAWAY!\n\n**Gewinn:** ${prizeLabel(prize)}\n\n`;
  desc += `**Wie teilnehmen?**\nReagiere mit ✅ auf diese Nachricht!\n\n`;
  const conditions = [];
  if (roleId) conditions.push(`🎭 Rolle: <@&${roleId}>`);
  if (minLevel > 0) conditions.push(`📊 Mindestens Level **${minLevel}**`);
  if (conditions.length) desc += `**Bedingungen:**\n${conditions.join("\n")}\n\n`;
  desc += `⏰ **Endet:** <t:${endSec}:R>\n📅 **Endet am:** <t:${endSec}:F>`;

  const embed = new EmbedBuilder().setColor(0xE74C3C).setTitle("🎁 GIVEAWAY").setDescription(desc).setFooter({ text: footer }).setTimestamp(startedAt);
  const btn = new ButtonBuilder().setCustomId(buildId(end, roleId, minLevel, creatorId)).setLabel("🎊 JETZT ZIEHEN (Team)").setStyle(ButtonStyle.Success);
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(btn)] };
}

async function startGiveaway(i) {
  if (!i.member.roles.cache.has(TEAM_ROLE)) {
    return i.reply({ content: "❌ Nur Team-Mitglieder können Giveaways starten!", flags: 64 });
  }

  const channel = i.options.getChannel("channel") || i.channel;
  const prize = i.options.getString("gewinn").trim();
  const durationMinutes = i.options.getInteger("dauer") ?? 60;
  if (durationMinutes > MAX_MINUTES) {
    return i.reply({ content: "❌ Ein Giveaway kann höchstens 60 Tage laufen (86400 Minuten).", flags: 64 });
  }
  const role = i.options.getRole("rolle");
  const minLevel = i.options.getInteger("mindest_level") ?? 0;

  if (!channel || !channel.isTextBased()) {
    return i.reply({ content: "❌ Der Channel muss ein Text-Channel sein!", flags: 64 });
  }
  if (durationMinutes <= 0) {
    return i.reply({ content: "❌ Die Dauer muss mindestens 1 Minute betragen!", flags: 64 });
  }

  // Doppelt abgeschickt? Dann nicht noch einmal posten
  const key = [i.user.id, channel.id, prize.toLowerCase()].join("|");
  if (Date.now() - (recent.get(key) || 0) < 2 * 60 * 1000) {
    return i.reply({ content: "ℹ️ Dieses Giveaway hast du gerade schon gestartet. Für ein zweites gleiches warte bitte 2 Minuten.", flags: 64 });
  }
  recent.set(key, Date.now());

  let msg;
  const end = Date.now() + durationMinutes * 60 * 1000;
  try {
    // Discord wartet nur 3 Sekunden auf eine Antwort -> zuerst Bescheid geben, dann posten
    await i.deferReply({ flags: 64 });
    msg = await channel.send(buildMessage({ prize, end, roleId: role?.id, minLevel, creatorId: i.user.id, footer: `Gestartet von ${i.user.username}`, startedAt: Date.now() }));
  } catch (e) {
    recent.delete(key);
    console.error("❌ Giveaway-Start Fehler:", e);
    if (i.deferred) await i.editReply("❌ Das Giveaway konnte nicht gepostet werden. Darf der Bot in diesem Channel schreiben?").catch(() => {});
    return;
  }

  tracked.set(msg.id, { channelId: channel.id, end });
  await msg.react("✅").catch(e => console.error("❌ Giveaway-Reaktion Fehler:", e.message));

  const conditions = role || minLevel > 0;
  log(i.client, "SUCCESS", "Giveaway", `Channel: ${channel.name}\nGewinn: ${prize}\nDauer: ${formatDuration(durationMinutes)}${conditions ? `\nBedingungen: ${[role ? "Rolle " + role.name : null, minLevel > 0 ? "Level " + minLevel : null].filter(Boolean).join(", ")}` : ""}\nVon: ${i.user.tag}`, i.user);
  return i.editReply(`✅ Giveaway in ${channel} gestartet! Endet in ${formatDuration(durationMinutes)}`).catch(() => {});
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

// Legt den User an, falls er noch keinen Eintrag hat
async function creditCoins(client, winner, amount) {
  try {
    const { data: lvl, error } = await supabase.from("levels").select("*").eq("user_id", winner.id).maybeSingle();
    if (error) throw new Error(error.message);
    const res = lvl
      ? await supabase.from("levels").update({ coins: (lvl.coins || 0) + amount }).eq("user_id", winner.id)
      : await supabase.from("levels").upsert({ user_id: winner.id, xp: 0, level: 0, coins: amount, total_xp: 0, xp_boost: 0, xp_boost_until: null });
    if (res.error) throw new Error(res.error.message);
    return true;
  } catch (e) {
    console.error("❌ Giveaway-Coins Fehler:", e.message);
    log(client, "ERROR", "Giveaway-Coins nicht gutgeschrieben", `Gewinner: ${winner.tag}\nCoins: ${amount}\nBitte von Hand gutschreiben.\nFehler: ${e.message}`, winner);
    return false;
  }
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
      const member = await message.guild.members.fetch(u.id).catch(e => {
        if (e.code === 10007 || e.code === 10013) return null; // nicht mehr auf dem Server
        throw e; // Discord-Störung: später noch einmal ziehen statt Teilnehmer zu verlieren
      });
      if (!member) continue;
      if (cfg.roleId && !member.roles.cache.has(cfg.roleId)) continue;
      if (cfg.minLevel > 0) {
        const { data: lvl, error } = await supabase.from("levels").select("level").eq("user_id", u.id).maybeSingle();
        if (error) throw new Error("Level nicht lesbar: " + error.message);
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

    const winEmbed = new EmbedBuilder()
      .setColor(0x57F287)
      .setTitle("🎁 GIVEAWAY BEENDET")
      .setDescription(`# 🎊 GEWINNER!\n\n**Gewinner:** ${winner}\n**Gewinn:** ${prizeText}\n\n**Gültige Teilnehmer:** ${valid.length}\n\nHerzlichen Glückwunsch! 🎉`)
      .setThumbnail(winner.displayAvatarURL())
      .setFooter({ text: drawnBy ? `Gezogen von ${drawnBy.username}` : "Automatisch gezogen" })
      .setTimestamp();

    await message.edit({ embeds: [winEmbed], components: [] });
    tracked.delete(messageId);

    // Erst beenden, dann gutschreiben: so gibt es auch nach einem Fehler nie zwei Gewinner
    const paid = isCoins ? await creditCoins(client, winner, coinAmount) : false;
    const claim = paid ? "Die Coins sind gutgeschrieben." : "Melde dich beim Team, um deinen Gewinn abzuholen.";

    // Ping im Channel, damit der Gewinner es mitbekommt
    await message.reply({ content: `🎉 Glückwunsch ${winner}! Du hast ${prizeText} gewonnen! ${claim}` }).catch(() => {});

    await winner.send({
      embeds: [new EmbedBuilder().setColor(0x57F287).setTitle("🎊 DU HAST GEWONNEN!")
        .setDescription(`**Glückwunsch!**\n\nDu hast das Giveaway gewonnen!\n\n**Gewinn:** ${prizeText}\n\n${claim}`)
        .setTimestamp()]
    }).catch(() => console.log(`⚠️ Konnte ${winner.tag} nicht per DM erreichen`));

    console.log(`✅ Giveaway-Gewinner: ${winner.tag}`);
    return true;
  } catch (e) {
    if (e.code === 10008 || e.code === 10003) tracked.delete(messageId); // Nachricht oder Channel gelöscht
    else console.error("❌ Giveaway-Ziehung Fehler:", e);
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

// Laufendes Giveaway aus einer Nachricht übernehmen
async function adopt(m, client) {
  if (m.author.id !== client.user.id || tracked.has(m.id)) return;
  const id = findDrawButton(m);
  if (!id) return;
  const cfg = parseId(id);
  tracked.set(m.id, { channelId: m.channelId, end: cfg.end });
  // Laufende Giveaways mit dem zwischenzeitlichen Text auf den gewohnten umstellen
  if (cfg.end > Date.now() && m.embeds[0]?.fields?.length) {
    await m.edit(buildMessage({ ...cfg, prize: prizeFromEmbed(m).replace(/\s*Coins$/i, ""), footer: m.embeds[0].footer?.text || "BettingLab", startedAt: m.createdTimestamp }))
      .catch(e => console.error("❌ Giveaway-Text Fehler:", e.message));
  }
}

// Fällige Giveaways ziehen. Klappt es nicht, wird mit wachsendem Abstand (höchstens 10 Minuten) neu versucht
async function drawDue(client) {
  const now = Date.now();
  await Promise.all([...tracked].filter(([, g]) => g.end <= now && (g.next || 0) <= now).map(async ([messageId, g]) => {
    if (drawing.has(messageId)) return;
    await drawWinner(client, g.channelId, messageId, null);
    if (!tracked.has(messageId)) return;
    g.tries = (g.tries || 0) + 1;
    g.next = Date.now() + Math.min(20000 * 2 ** (g.tries - 1), 10 * 60 * 1000);
  }));
}

// Beim Start: laufende Giveaways aus den Nachrichten wiederfinden + Timer starten
async function initGiveaways(client) {
  setInterval(() => drawDue(client).catch(e => console.error("❌ Giveaway-Timer Fehler:", e)), 20000);

  let open = [];
  for (const guild of client.guilds.cache.values()) {
    const me = guild.members.me;
    for (const ch of guild.channels.cache.values()) {
      if (!ch.isTextBased() || ch.isThread() || !ch.messages) continue;
      if (me && !ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
      open.push({ ch, before: undefined });
    }
  }
  // Seite für Seite über alle Channels: Neues zuerst, danach weiter zurück für lange Giveaways
  for (let page = 0; page < SCAN_PAGES && open.length; page++) {
    const more = [];
    for (const x of open) {
      try {
        const msgs = await x.ch.messages.fetch({ limit: 100, before: x.before, cache: false });
        for (const m of msgs.values()) await adopt(m, client);
        if (msgs.size === 100) more.push({ ch: x.ch, before: msgs.last().id });
      } catch (e) { /* Channel nicht lesbar */ }
    }
    open = more;
  }
  const running = [...tracked.values()].filter(g => g.end > Date.now()).length;
  console.log(`🎁 ${running} laufende Giveaway(s) gefunden`);
}

module.exports = { buildMessage, prizeFromEmbed, startGiveaway, handleGiveawayDraw, initGiveaways, BTN_PREFIX };
