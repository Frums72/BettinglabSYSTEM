// ─── serverlog.js ─────────────────────────────────────────────────────────────
// Schreibt alles in den Log-Kanal, was auf dem Server passiert:
// Nachrichten, Voice, Mitglieder, Rollen, Kanäle, Einladungen, Befehle, Buttons, Fehler.

const { AuditLogEvent, PermissionFlagsBits } = require("discord.js");
const { log, flush, cut, LOG_CHANNEL_ID } = require("./logger");

let showContent = true; // false, wenn der Log-Kanal für alle sichtbar ist (Schutz privater Inhalte)

const ACTIONS = {
  GuildUpdate: ["SERVER", "Server-Einstellungen geändert"],
  ChannelCreate: ["SERVER", "Kanal erstellt"], ChannelUpdate: ["SERVER", "Kanal geändert"], ChannelDelete: ["SERVER", "Kanal gelöscht"],
  ChannelOverwriteCreate: ["SERVER", "Kanal-Rechte hinzugefügt"], ChannelOverwriteUpdate: ["SERVER", "Kanal-Rechte geändert"], ChannelOverwriteDelete: ["SERVER", "Kanal-Rechte entfernt"],
  MemberKick: ["MOD", "Mitglied gekickt"], MemberPrune: ["MOD", "Inaktive Mitglieder entfernt"],
  MemberBanAdd: ["MOD", "Mitglied gebannt"], MemberBanRemove: ["MOD", "Mitglied entbannt"],
  MemberUpdate: ["MOD", "Mitglied geändert"], MemberRoleUpdate: ["MOD", "Rollen eines Mitglieds geändert"],
  MemberMove: ["VOICE", "Mitglied in anderen Sprachkanal verschoben"], MemberDisconnect: ["VOICE", "Mitglied aus Sprachkanal getrennt"],
  BotAdd: ["WARN", "Bot zum Server hinzugefügt"],
  RoleCreate: ["SERVER", "Rolle erstellt"], RoleUpdate: ["SERVER", "Rolle geändert"], RoleDelete: ["SERVER", "Rolle gelöscht"],
  InviteUpdate: ["INVITE", "Einladung geändert"],
  WebhookCreate: ["WARN", "Webhook erstellt"], WebhookUpdate: ["SERVER", "Webhook geändert"], WebhookDelete: ["SERVER", "Webhook gelöscht"],
  EmojiCreate: ["SERVER", "Emoji erstellt"], EmojiUpdate: ["SERVER", "Emoji geändert"], EmojiDelete: ["SERVER", "Emoji gelöscht"],
  StickerCreate: ["SERVER", "Sticker erstellt"], StickerUpdate: ["SERVER", "Sticker geändert"], StickerDelete: ["SERVER", "Sticker gelöscht"],
  MessageDelete: ["MOD", "Nachricht von jemand anderem gelöscht"], MessageBulkDelete: ["MOD", "Viele Nachrichten gelöscht"],
  MessagePin: ["MESSAGE", "Nachricht angepinnt"], MessageUnpin: ["MESSAGE", "Nachricht losgelöst"],
  IntegrationCreate: ["WARN", "App/Integration hinzugefügt"], IntegrationUpdate: ["SERVER", "App/Integration geändert"], IntegrationDelete: ["SERVER", "App/Integration entfernt"],
  ThreadCreate: ["SERVER", "Thread erstellt"], ThreadUpdate: ["SERVER", "Thread geändert"], ThreadDelete: ["SERVER", "Thread gelöscht"],
  GuildScheduledEventCreate: ["SERVER", "Event erstellt"], GuildScheduledEventUpdate: ["SERVER", "Event geändert"], GuildScheduledEventDelete: ["SERVER", "Event gelöscht"],
  AutoModerationRuleCreate: ["SERVER", "Discord-AutoMod-Regel erstellt"], AutoModerationRuleUpdate: ["SERVER", "Discord-AutoMod-Regel geändert"], AutoModerationRuleDelete: ["SERVER", "Discord-AutoMod-Regel gelöscht"],
  AutoModerationBlockMessage: ["MOD", "Discord-AutoMod hat Nachricht blockiert"]
};
const BY_ID = {};
Object.keys(ACTIONS).forEach(function(k) { if (AuditLogEvent[k] !== undefined) BY_ID[AuditLogEvent[k]] = ACTIONS[k]; });

const FIELDS = {
  name: "Name", nick: "Spitzname", topic: "Beschreibung", nsfw: "Altersbeschränkung", rate_limit_per_user: "Slowmode (Sek.)",
  permissions: "Rechte", color: "Farbe", hoist: "Getrennt anzeigen", mentionable: "Erwähnbar", communication_disabled_until: "Timeout bis",
  mute: "Stumm", deaf: "Taub", $add: "Rolle dazu", $remove: "Rolle weg", channel_id: "Kanal", icon_hash: "Icon"
};
const SKIP_FIELDS = ["id", "type", "flags", "version", "permission_overwrites", "allow", "deny", "colors", "tags"];
const SECRET = /token|secret|url/i;

function value(v) {
  if (v === undefined || v === null || v === "") return "–";
  if (v === true) return "ja";
  if (v === false) return "nein";
  if (Array.isArray(v)) return v.map(function(x) { return x && x.name ? x.name : value(x); }).join(", ");
  if (typeof v === "object") return cut(JSON.stringify(v), 100);
  return cut(v, 200);
}

function who(u) { return u ? "<@" + u.id + "> · " + (u.tag || u.username || "?") : "unbekannt"; }
function where(ch) { return ch ? "<#" + ch.id + "> (#" + (ch.name || "?") + ")" : "unbekannt"; }
function quote(text) {
  if (!text) return "*(kein Text)*";
  return showContent ? cut(text, 900) : "*(ausgeblendet, weil der Log-Kanal öffentlich ist)*";
}

function auditText(entry) {
  const t = entry.target;
  const lines = ["Von: " + who(entry.executor || (entry.executorId ? { id: entry.executorId } : null))];
  if (["User"].includes(entry.targetType) && entry.targetId) lines.push("Mitglied: " + who(t && t.tag ? t : { id: entry.targetId }));
  else if (entry.targetType === "Channel" && entry.targetId) lines.push("Kanal: <#" + entry.targetId + ">" + (t && t.name ? " (" + t.name + ")" : ""));
  else if (t && t.name) lines.push("Betrifft: " + t.name);
  if (entry.extra && entry.extra.count) lines.push("Anzahl: " + entry.extra.count);
  (entry.changes || []).forEach(function(c) {
    if (SKIP_FIELDS.includes(c.key) || SECRET.test(c.key)) return;
    const name = FIELDS[c.key] || c.key;
    if (c.key === "$add" || c.key === "$remove") lines.push(name + ": **" + value(c.new) + "**");
    else if (c.key === "communication_disabled_until") lines.push(c.new ? "Timeout bis: <t:" + Math.floor(new Date(c.new) / 1000) + ":f>" : "Timeout aufgehoben");
    else lines.push(name + ": " + value(c.old) + " → **" + value(c.new) + "**");
  });
  if (entry.reason) lines.push("Grund: " + cut(entry.reason, 300));
  return lines.join("\n");
}

function startServerLog(client) {
  // Ein Fehler beim Loggen darf nie den Bot stören
  function on(event, fn) {
    client.on(event, async function() {
      try { await fn.apply(null, arguments); } catch (e) { console.error("Serverlog Fehler (" + event + "):", e && e.message ? e.message : e); }
    });
  }

  // ── Nachrichten ──
  on("messageDelete", function(m) {
    if (!m.guildId || m.channelId === LOG_CHANNEL_ID || (m.author && m.author.bot)) return;
    const files = m.attachments && m.attachments.size ? "\nAnhänge: " + m.attachments.map(function(a) { return a.name; }).join(", ") : "";
    log(client, "MESSAGE", "Nachricht gelöscht",
      "Kanal: " + where(m.channel) + "\n" + (m.partial ? "Inhalt unbekannt (zu alt, Bot hatte sie nicht im Speicher)" : quote(m.content) + files), m.author);
  });
  on("messageDeleteBulk", function(messages, channel) {
    if (channel.id === LOG_CHANNEL_ID) return;
    const list = Array.from(messages.values()).reverse().filter(function(m) { return m.author; })
      .map(function(m) { return "**" + m.author.username + ":** " + cut(quote(m.content), 120); });
    log(client, "MESSAGE", messages.size + " Nachrichten auf einmal gelöscht", "Kanal: " + where(channel) + "\n" + list.join("\n"));
  });
  on("messageUpdate", function(oldM, newM) {
    if (!newM.guildId || (newM.author && newM.author.bot)) return;
    if (oldM.partial || oldM.content === newM.content) return; // z.B. nur Link-Vorschau dazugekommen
    log(client, "MESSAGE", "Nachricht bearbeitet",
      "Kanal: " + where(newM.channel) + " · [Zur Nachricht](" + newM.url + ")\n\n**Vorher:** " + quote(oldM.content) + "\n**Nachher:** " + quote(newM.content), newM.author);
  });

  // ── Voice ──
  on("voiceStateUpdate", function(a, b) {
    const user = (b.member || a.member || {}).user;
    if (!user || user.bot) return;
    if (a.channelId !== b.channelId) {
      if (!a.channelId) log(client, "VOICE", "Sprachkanal betreten", where(b.channel), user);
      else if (!b.channelId) log(client, "VOICE", "Sprachkanal verlassen", where(a.channel), user);
      else log(client, "VOICE", "Sprachkanal gewechselt", where(a.channel) + " → " + where(b.channel), user);
    }
    if (b.channelId && !!a.streaming !== !!b.streaming) log(client, "VOICE", b.streaming ? "Stream gestartet" : "Stream beendet", where(b.channel), user);
  });

  // ── Einladungen ──
  on("inviteCreate", function(inv) {
    log(client, "INVITE", "Einladung erstellt", "Code: " + inv.code + "\nKanal: " + where(inv.channel) + "\nMax. Nutzungen: " + (inv.maxUses || "unbegrenzt") +
      "\nLäuft ab: " + (inv.expiresTimestamp ? "<t:" + Math.floor(inv.expiresTimestamp / 1000) + ":R>" : "nie"), inv.inviter);
  });
  on("inviteDelete", function(inv) { log(client, "INVITE", "Einladung gelöscht oder abgelaufen", "Code: " + inv.code + "\nKanal: " + where(inv.channel)); });

  // ── Mitglieder ──
  on("guildMemberAdd", function(m) {
    const days = Math.floor((Date.now() - m.user.createdTimestamp) / 86400000);
    log(client, days < 7 ? "WARN" : "JOIN", days < 7 ? "Neues Mitglied mit sehr neuem Account" : "Neues Mitglied",
      "Discord-Account seit: <t:" + Math.floor(m.user.createdTimestamp / 1000) + ":D> (" + days + " Tage)\nMitglieder jetzt: " + m.guild.memberCount, m.user);
  });
  on("guildMemberRemove", function(m) {
    const roles = m.roles && m.roles.cache ? m.roles.cache.filter(function(r) { return r.id !== m.guild.id; }).map(function(r) { return r.name; }).join(", ") : "";
    log(client, "LEAVE", "Mitglied weg", "Dabei seit: " + (m.joinedTimestamp ? "<t:" + Math.floor(m.joinedTimestamp / 1000) + ":D>" : "unbekannt") +
      "\nRollen: " + (roles || "keine") + "\nMitglieder jetzt: " + m.guild.memberCount, m.user);
  });
  on("guildMemberUpdate", function(a, b) {
    if (!a.partial && !a.premiumSince && b.premiumSince) log(client, "SUCCESS", "Server geboostet 🚀", "Danke!", b.user);
    if (!a.partial && a.premiumSince && !b.premiumSince) log(client, "WARN", "Boost beendet", "-", b.user);
    if (!a.partial && a.pending && !b.pending) log(client, "JOIN", "Regeln akzeptiert", "-", b.user);
  });
  on("userUpdate", function(a, b) {
    if (a.partial || b.bot) return;
    const d = [];
    if (a.username !== b.username) d.push("Benutzername: " + a.username + " → **" + b.username + "**");
    if (a.globalName !== b.globalName) d.push("Anzeigename: " + (a.globalName || "–") + " → **" + (b.globalName || "–") + "**");
    if (a.avatar !== b.avatar) d.push("Profilbild geändert");
    if (d.length) log(client, "INFO", "Profil geändert", d.join("\n"), b);
  });

  // ── Alles, was Team, Admins und andere Bots tun (mit Name, wer es war) ──
  on("guildAuditLogEntryCreate", function(entry) {
    const a = BY_ID[entry.action];
    if (!a || entry.executorId === client.user.id) return; // eigene Aktionen loggt der Bot schon selbst
    const text = auditText(entry);
    if (text.split("\n").length < 2) return;
    log(client, a[0], a[1], text);
  });

  // ── Befehle, Buttons, Reaktionen ──
  on("interactionCreate", function(i) {
    if (i.isChatInputCommand()) {
      const opts = ((i.options && i.options.data) || []).map(function(o) {
        return o.name + ": " + (o.user ? o.user.tag : o.channel ? "#" + o.channel.name : o.role ? "@" + o.role.name : cut(o.value, 200));
      });
      log(client, "COMMAND", "/" + i.commandName, (i.guildId ? "Kanal: " + where(i.channel) : "per Direktnachricht") + (opts.length ? "\n" + opts.join("\n") : ""), i.user);
    } else if (i.isModalSubmit() || (i.customId && !/^(bj_|hl_|race_)/.test(i.customId))) { // Spielzüge nicht: das Ergebnis wird geloggt
      const b = i.component && i.component.label ? "„" + i.component.label + "“" : i.customId;
      log(client, "COMMAND", i.isModalSubmit() ? "Formular abgeschickt" : i.values ? "Auswahl getroffen" : "Button gedrückt",
        b + (i.values ? "\nAuswahl: " + i.values.join(", ") : "") + "\n" + (i.guildId ? "Kanal: " + where(i.channel) : "per Direktnachricht"), i.user);
    }
  });
  function reaction(title) {
    return function(r, user) {
      if (!r.message.guildId || user.bot || user.id === client.user.id) return;
      log(client, "MESSAGE", title + " " + (r.emoji.id ? ":" + r.emoji.name + ":" : r.emoji.name),
        "Kanal: <#" + r.message.channelId + "> · [Zur Nachricht](https://discord.com/channels/" + r.message.guildId + "/" + r.message.channelId + "/" + r.message.id + ")",
        { id: user.id, tag: user.tag || user.username || "?" });
    };
  }
  on("messageReactionAdd", reaction("Reaktion"));
  on("messageReactionRemove", reaction("Reaktion entfernt"));

  // ── Technik ──
  on("error", function(e) { console.error("Discord Fehler:", e); log(client, "ERROR", "Discord-Verbindungsfehler", e.message); });
  on("shardResume", function() { log(client, "INFO", "Verbindung zu Discord wiederhergestellt", "-"); });
  process.on("unhandledRejection", function(e) {
    console.error("Unbehandelter Fehler:", e);
    log(client, "ERROR", "Unbehandelter Fehler", e && e.message ? e.message : String(e));
  });
  // Beim Neustart (Railway) die letzten Einträge noch abschicken
  process.once("SIGTERM", async function() {
    log(client, "INFO", "Bot wird beendet", "Neustart oder Update");
    setTimeout(function() { process.exit(0); }, 6000).unref();
    await require("./levels").refundAll().catch(function() {}); // Einsätze aus laufenden Spielen zurückgeben
    await flush(client).catch(function() {});
    process.exit(0);
  });

  // ── Selbsttest beim Start ──
  client.once("clientReady", async function() {
    try {
      const ch = await client.channels.fetch(LOG_CHANNEL_ID);
      const me = ch.guild.members.me || await ch.guild.members.fetchMe();
      const audit = me.permissions.has(PermissionFlagsBits.ViewAuditLog);
      showContent = !ch.permissionsFor(ch.guild.roles.everyone).has(PermissionFlagsBits.ViewChannel);
      console.log("📝 Server-Log aktiv | Audit-Log-Recht: " + (audit ? "ja" : "NEIN") + " | Log-Kanal privat: " + (showContent ? "ja" : "NEIN"));
      if (!audit) log(client, "WARN", "Mir fehlt ein Recht", "Bitte gib der Bot-Rolle das Recht **Audit-Log einsehen**. Sonst sehe ich nicht, wer Rollen, Kanäle oder Bans geändert hat.");
      if (!showContent) log(client, "WARN", "Dieser Log-Kanal ist für alle sichtbar", "Gelöschte und bearbeitete Texte zeige ich deshalb nicht an. Stell den Kanal auf privat und starte den Bot neu.");
    } catch (e) { console.error("Server-Log Selbsttest:", e && e.message ? e.message : e); }
  });
}

module.exports = { startServerLog };
