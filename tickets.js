const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  AttachmentBuilder
} = require("discord.js");

const { log } = require("./logger");
const supabase = require("./db");

const CATEGORY_ID     = "1496997563637698580";
const SUPPORT_ROLE_ID = "963870711678640188";
const IMAGE = "https://s1.directupload.eu/images/260424/twd9ydz3.jpg";
const COLOR = 0xE67E22;

const tickets = new Map();
// userTickets: userId -> channelId (um doppelte Tickets zu verhindern)
const userTickets = new Map();
const PRIORITY_LEVELS = ["keine", "Low", "Medium", "High"];


const creating = new Set();
let numberLock = Promise.resolve();

// Fortlaufende Ticket-Nummer pro Kategorie (Counter in Supabase + Sicherheitsnetz über vorhandene Channels)
function nextTicketNumber(guild, prefix) {
  const run = numberLock.then(async function() {
    let counter = 0;
    let rows = [];
    const { data, error } = await supabase.from("ticket_counters").select("*").eq("category", prefix);
    if (error) {
      console.error("❌ ticket_counters lesen:", error.message);
    } else if (data) {
      rows = data;
      counter = Math.max(0, ...data.map(function(r) { return Number(r.next_number) || 0; }));
    }

    let maxExisting = 0;
    const re = new RegExp("^" + prefix + "-(\\d+)$");
    guild.channels.cache.forEach(function(ch) {
      const m = ch.name.match(re);
      if (m) maxExisting = Math.max(maxExisting, parseInt(m[1], 10));
    });

    const number = Math.max(counter, maxExisting + 1, 1);

    let res;
    if (rows.length > 0) {
      res = await supabase.from("ticket_counters").update({ next_number: number + 1 }).eq("category", prefix);
    } else {
      res = await supabase.from("ticket_counters").insert({ category: prefix, next_number: number + 1 });
    }
    if (res.error) console.error("❌ ticket_counters schreiben:", res.error.message);

    return number;
  });
  numberLock = run.catch(function() {});
  return run;
}

// FIX: Tickets nach Bot-Restart wiederherstellen
async function restoreTickets(guild, client) {
  try {
    const category = guild.channels.cache.get(CATEGORY_ID);
    if (!category || category.type !== ChannelType.GuildCategory) return;

    let restored = 0;
    const toRestore = [];
    category.children.cache.forEach(function(channel) {
      // Nur Text-Channels die mit "ticket-" beginnen
      if (channel.type !== ChannelType.GuildText) return;
      if (!channel.name.match(/^(support|promo|bewerbung|bug)-\d+$/)) return;

      // Creator aus Permissions extrahieren
      const permissions = channel.permissionOverwrites.cache;
      let creatorId = null;

      permissions.forEach(function(perm, id) {
        // Nicht die Guild-ID oder Support-Role
        if (id === guild.id || id === SUPPORT_ROLE_ID) return;
        // User mit ViewChannel Permission = Creator
        if (perm.allow.has(PermissionFlagsBits.ViewChannel)) {
          creatorId = id;
        }
      });

      if (!creatorId) return;

      const prefix = channel.name.split("-")[0];
      const catNames = { support: "Support", promo: "Promo", bewerbung: "Bewerbung", bug: "Bug" };
      const data = {
        category: catNames[prefix] || "Unknown",
        creator: creatorId,
        claimedBy: null,
        priority: "keine",
        messageId: null,
        createdAt: channel.createdTimestamp || Date.now()
      };

      userTickets.set(creatorId, channel.id);
      tickets.set(channel.id, data);
      toRestore.push({ channel, data });
      restored++;
    });

    // Die Ticket-Nachricht mit den Buttons wiederfinden, damit Claim/Priority nach Neustart weiter funktionieren
    for (const item of toRestore) {
      try {
        const msgs = await item.channel.messages.fetch({ limit: 20, after: "0" });
        const botMsg = msgs.find(function(m) {
          return m.author.id === client.user.id && m.components.length > 0 &&
            m.components.some(function(r) { return r.components.some(function(c) { return c.customId === "claim_ticket"; }); });
        });
        if (botMsg) {
          item.data.messageId = botMsg.id;
          // Bearbeiter und Priorität stehen in der Nachricht
          const text = (botMsg.embeds[0] && botMsg.embeds[0].description) || "";
          const claimed = text.match(/Bearbeiter: <@(\d+)>/);
          const prio = text.match(/Priorität: (Low|Medium|High)/);
          if (claimed) item.data.claimedBy = claimed[1];
          if (prio) item.data.priority = prio[1];
        }
      } catch (e) { /* Channel nicht lesbar */ }
    }

    if (restored > 0) {
      log(client, "INFO", "Tickets wiederhergestellt",
        restored + " offene Tickets nach Bot-Restart wiederhergestellt"
      );
    }
  } catch (e) {
    log(client, "ERROR", "Ticket-Restore fehlgeschlagen", e.message);
  }
}

async function sendPanel(channel) {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle("🎫 Access and Support")
    .setDescription(
      "Bitte wähle die richtige Kategorie für dein Ticket aus.\n\n" +
      "📥 **Allgemeiner Support**\n" +
      "Allgemeine Fragen die nicht öffentlich beantwortet werden können.\n\n" +
      "📢 **Promo**\n" +
      "Du möchtest deine Promo anfordern? (Zugang zum Discord, Promo-Aktion..)\n\n" +
      "📝 **Bewerbung**\n" +
      "Derzeit läuft eine Bewerbungsphase? Hier kannst du dich bewerben!\n\n" +
      "🐞 **Bug Report**\n" +
      "Du hast einen Fehler gefunden oder etwas funktioniert nicht?\nHier kannst du es direkt ans Team melden!\n\n" +
      "⚠️ **Bitte beachte:**\n" +
      "Tickets werden schnellstmöglich bearbeitet, wir bitten um Geduld!"
    )
    .setImage(IMAGE);

  const menu = new StringSelectMenuBuilder()
    .setCustomId("ticket_select")
    .setPlaceholder("Kategorie auswählen")
    .addOptions([
      { label: "Support",    value: "Support",    emoji: "📥" },
      { label: "Promo",      value: "Promo",      emoji: "📢" },
      { label: "Bewerbung",  value: "Bewerbung",  emoji: "📝" },
      { label: "Bug Report", value: "Bug",        emoji: "🐞" }
    ]);

  await channel.send({
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)]
  });
}

function buildTicketEmbed(d) {
  const created = new Date(d.createdAt).toLocaleString("de-DE");
  return new EmbedBuilder()
    .setColor(COLOR)
    .setDescription(
      "<@" + d.creator + ">, Willkommen im Support!\n\n" +
      "👤 Bearbeiter: " + (d.claimedBy ? "<@" + d.claimedBy + ">" : "noch niemand") + "\n" +
      "📁 Kategorie: " + d.category + "\n" +
      (d.priority !== "keine" ? "⚡ Priorität: " + d.priority + "\n" : "") +
      "🕞 Zeitpunkt: " + created + "\n\n" +
      "💬 Bitte beschreibe dein Anliegen so genau wie möglich. Jemand aus unserem Support Team wird dir schnellstmöglich weiterhelfen!"
    )
    .setImage(IMAGE);
}

function buildButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("claim_ticket").setLabel("Claim").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("priority_ticket").setLabel("Priority").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("close_ticket").setLabel("Close").setStyle(ButtonStyle.Danger)
  );
}

async function updateTicket(channel, d) {
  if (!d || !d.messageId) return;
  const msg = await channel.messages.fetch(d.messageId).catch(function() { return null; });
  if (!msg) return;
  await msg.edit({ embeds: [buildTicketEmbed(d)], components: [buildButtons()] });
}

async function handleInteraction(i, client) {

  // CREATE
  if (i.isStringSelectMenu() && i.customId === "ticket_select") {
    await i.deferReply({ flags: 64 });

    // Prüfen ob User bereits ein offenes Ticket hat
    const existingChannelId = userTickets.get(i.user.id);
    if (existingChannelId) {
      const existingChannel = i.guild.channels.cache.get(existingChannelId);
      if (existingChannel) {
        return i.editReply({
          content: "Du hast bereits ein offenes Ticket: " + existingChannel.toString() + "\nBitte schließe es zuerst bevor du ein neues eröffnest."
        });
      } else {
        // Channel existiert nicht mehr, Eintrag entfernen
        userTickets.delete(i.user.id);
      }
    }

    const category = i.values[0];
    
    if (creating.has(i.user.id)) {
      return i.editReply({ content: "Dein Ticket wird gerade erstellt, bitte einen Moment Geduld." });
    }
    creating.add(i.user.id);

    let channel;
    try {
      const categoryPrefix = category.toLowerCase().replace(/\s+/g, "-").replace("bug-report", "bug");
      const ticketNumber = await nextTicketNumber(i.guild, categoryPrefix);
      const safeName = (categoryPrefix + "-" + ticketNumber).slice(0, 100);

      channel = await i.guild.channels.create({
        name: safeName,
        type: ChannelType.GuildText,
        parent: CATEGORY_ID,
        permissionOverwrites: [
          { id: i.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
          { id: i.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
          { id: SUPPORT_ROLE_ID, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }
        ]
      });
    } catch (e) {
      creating.delete(i.user.id);
      console.error("Ticket-Erstellung Fehler:", e);
      log(client, "ERROR", "Ticket konnte nicht erstellt werden", e.message, i.user);
      return i.editReply({ content: "❌ Das Ticket konnte nicht erstellt werden. Bitte versuche es später nochmal oder melde dich beim Team." });
    }

    const d = {
      category: category,
      creator: i.user.id,
      claimedBy: null,
      priority: "keine",
      messageId: null,
      createdAt: Date.now()
    };

    tickets.set(channel.id, d);
    userTickets.set(i.user.id, channel.id);
    creating.delete(i.user.id);

    await channel.send("<@" + i.user.id + "> <@&" + SUPPORT_ROLE_ID + ">");

    const msg = await channel.send({
      embeds: [buildTicketEmbed(d)],
      components: [buildButtons()]
    });

    d.messageId = msg.id;

    log(client, "TICKET", "Ticket erstellt", "Kategorie: " + category + "\nUser: " + i.user.tag, i.user);

    return i.editReply({ content: "Dein Ticket wurde erstellt: " + channel.toString() });
  }

  if (!i.isButton() || !["claim_ticket", "priority_ticket", "close_ticket"].includes(i.customId)) return;

  const d = tickets.get(i.channel && i.channel.id);
  if (!d) return i.reply({ content: "❌ Dieses Ticket kenne ich nicht mehr. Bitte lösch den Channel von Hand.", flags: 64 });

  // CLAIM - nur Team
  if (i.customId === "claim_ticket") {
    if (!i.member.roles.cache.has(SUPPORT_ROLE_ID)) {
      log(client, "WARN", "Unberechtigter Zugriff",
        "User: " + i.user.tag + " versuchte Ticket zu claimen ohne Support-Rolle",
        i.user
      );
      return i.reply({ content: "Nur das Support-Team kann Tickets claimen.", flags: 64 });
    }
    await i.deferReply();
    d.claimedBy = i.user.id;
    await updateTicket(i.channel, d);
    log(client, "TICKET", "Ticket geclaimed", "Channel: " + i.channel.name, i.user);
    return i.editReply({ content: "🙋 Ticket übernommen von <@" + i.user.id + ">" });
  }

  // PRIORITY - nur Team
  if (i.customId === "priority_ticket") {
    if (!i.member.roles.cache.has(SUPPORT_ROLE_ID)) {
      log(client, "WARN", "Unberechtigter Zugriff",
        "User: " + i.user.tag + " versuchte Priority zu ändern ohne Support-Rolle",
        i.user
      );
      return i.reply({ content: "Nur das Support-Team kann die Priority ändern.", flags: 64 });
    }
    await i.deferReply({ flags: 64 });
    const idx = PRIORITY_LEVELS.indexOf(d.priority);
    d.priority = PRIORITY_LEVELS[(idx + 1) % PRIORITY_LEVELS.length];
    await updateTicket(i.channel, d);
    log(client, "TICKET", "Priority geändert", "Priority: " + d.priority, i.user);
    return i.editReply({ content: "⚡ Priorität: " + d.priority });
  }

  // CLOSE - nur Team
  if (i.customId === "close_ticket") {
    if (!i.member.roles.cache.has(SUPPORT_ROLE_ID)) {
      log(client, "WARN", "Unberechtigter Zugriff",
        "User: " + i.user.tag + " versuchte Ticket zu schließen ohne Support-Rolle",
        i.user
      );
      return i.reply({ content: "Nur das Support-Team kann Tickets schließen.", flags: 64 });
    }

    await i.deferUpdate();
    if (d.closing) return; // Doppelklick
    d.closing = true;

    const closedAt = new Date().toLocaleString("de-DE");
    const closedBy = i.user.username;

    // Ganzer Verlauf (bis 2000 Nachrichten), neueste zuerst
    const fetched = [];
    try {
      while (fetched.length < 2000) {
        const last = fetched[fetched.length - 1];
        const page = await i.channel.messages.fetch({ limit: 100, before: last && last.id });
        fetched.push(...page.values());
        if (page.size < 100) break;
      }
    } catch (e) { console.error("Ticket-Verlauf Fehler:", e.message); }

    var transcriptText = "Ticket Transcript - " + i.channel.name + "\n";
    transcriptText += "Kategorie: " + d.category + " | Priority: " + d.priority + "\n";
    transcriptText += "Erstellt von: " + d.creator + " | Bearbeitet von: " + (d.claimedBy || "niemand") + "\n";
    transcriptText += "Geschlossen: " + closedAt + " von: " + closedBy + "\n";
    transcriptText += "----------------------------------------\n\n";

    if (fetched.length) {
      transcriptText += fetched
        .map(function(m) {
          return "[" + new Date(m.createdTimestamp).toLocaleString("de-DE") + "] " + m.author.tag + ": " + m.content + m.attachments.map(function(a) { return " [Datei: " + a.name + "]"; }).join("");
        })
        .reverse()
        .join("\n");
    }

    const file = new AttachmentBuilder(
      Buffer.from(transcriptText, "utf8"),
      { name: "transcript-" + i.channel.name + ".txt" }
    );

    try {
      const creator = await client.users.fetch(d.creator);
      await creator.send({
        content: "Dein Ticket wurde geschlossen.",
        embeds: [
          new EmbedBuilder()
            .setColor(COLOR)
            .setTitle("🔒 Ticket geschlossen")
            .setDescription(
              "Dein Ticket wurde erfolgreich geschlossen.\n\n" +
              "👤 Geschlossen von: " + closedBy + "\n" +
              "📁 Kategorie: " + d.category + "\n" +
              "🕞 Zeitpunkt: " + closedAt + "\n\n" +
              "💬 Solltest du weitere Fragen haben, kannst du jederzeit ein neues Ticket erstellen."
            )
            .setImage(IMAGE)
        ],
        files: [file]
      });
    } catch (e) {
      log(client, "WARN", "Ticket-Transcript konnte nicht gesendet werden",
        "User: " + d.creator + " | Error: " + e.message
      );
    }

    // DM an Übernehmer (claimer) senden
    if (d.claimedBy && d.claimedBy !== i.user.id) {
      try {
        const claimer = await client.users.fetch(d.claimedBy);
        await claimer.send({
          embeds: [
            new EmbedBuilder()
              .setColor(0xED4245)
              .setTitle("🔒 Ticket geschlossen")
              .setDescription(
                "Ein Ticket das du übernommen hattest wurde geschlossen.\n\n" +
                "🎫 Ticket: " + i.channel.name + "\n" +
                "👤 Geschlossen von: " + closedBy + "\n" +
                "🕞 Zeitpunkt: " + closedAt
              )
          ]
        });
      } catch(e) { /* User hat DMs deaktiviert */ }
    }

    log(client, "TICKET", "Ticket geschlossen",
      "Channel: " + i.channel.name +
      "\nErstellt von: <@" + d.creator + ">" +
      "\nÜbernommen von: " + (d.claimedBy ? "<@" + d.claimedBy + ">" : "niemand") +
      "\nGeschlossen von: " + closedBy,
      i.user
    );

    // Transcript auch in Log Channel senden
    try {
      const LOG_CHANNEL_ID = "963870194172829696";
      const logCh = client.channels.cache.get(LOG_CHANNEL_ID) || await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
      if (logCh) {
        await logCh.send({
          content: "📄 **Ticket Transcript** - " + i.channel.name,
          files: [file]
        });
      }
    } catch(e) { console.log("⚠️ Transcript Log Fehler:", e.message); }

    userTickets.delete(d.creator);
    tickets.delete(i.channel.id);

    await i.channel.send("Ticket wird geschlossen...").catch(function() {});
    setTimeout(function() {
      i.channel.delete().catch(function(e) {
        log(client, "ERROR", "Ticket-Channel konnte nicht gelöscht werden", "Channel: " + i.channel.name + "\nFehler: " + e.message);
      });
    }, 3000);
  }
}

module.exports = { sendPanel, handleInteraction, restoreTickets };
