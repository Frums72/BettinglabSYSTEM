const { EmbedBuilder } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");
const { withLock, must, fetchAll } = require("./store");

const TEAM_ROLE_ID = "963870711678640188";
const COLOR        = 0xE67E22;
const IMAGE        = "https://s1.directupload.eu/images/260424/twd9ydz3.jpg";

// guild.id -> Map<code, { uses, inviter }>
const cache = new Map();
// Nutzungen, die noch keinem Beitritt zugeordnet sind (zwei Leute kommen gleichzeitig)
const surplus = new Map();
const SURPLUS_MS = 20000;

// ─── Datenbank ───────────────────────────────────────────────────────────────

async function getUser(userId) {
  const row = must(await supabase.from("invites").select("*").eq("user_id", userId).maybeSingle(), "invites") || {};
  return { user_id: userId, normal: row.normal || 0, betlab: row.betlab || 0 };
}

// Ändert den Stand eines Users. fn bekommt den aktuellen Stand und gibt den neuen zurück.
function changeInvites(userId, fn) {
  return withLock("invites:" + userId, async function() {
    const before = await getUser(userId);
    const next = fn(before);
    const after = { user_id: userId, normal: Math.max(0, next.normal), betlab: Math.max(0, next.betlab) };
    must(await supabase.from("invites").upsert(after, { onConflict: "user_id" }), "invites speichern");
    return { before, after };
  });
}

function points(u) { return (u.normal || 0) + (u.betlab || 0) * 2; }

async function getRanking() {
  return (await fetchAll("invites", "*", "user_id")).sort(function(a, b) { return points(b) - points(a); });
}

async function getJoinTrack(memberId) {
  const rows = must(await supabase.from("join_tracker").select("*").eq("member_id", memberId).limit(1), "join_tracker");
  return (rows && rows[0]) || null;
}

async function deleteJoinTrack(memberId) {
  must(await supabase.from("join_tracker").delete().eq("member_id", memberId), "join_tracker löschen");
}

async function saveJoinTrack(memberId, inviterId, code) {
  await deleteJoinTrack(memberId);
  must(await supabase.from("join_tracker").insert({
    member_id: memberId, inviter_id: inviterId, code: code, joined_at: new Date().toISOString()
  }), "join_tracker speichern");
}

// ─── Invite Cache ─────────────────────────────────────────────────────────────

function toMap(invites) {
  return new Map(invites.map(function(i) { return [i.code, { uses: i.uses || 0, inviter: i.inviter, maxUses: i.maxUses || 0 }]; }));
}

async function cacheInvites(guild) {
  try {
    const invites = await guild.invites.fetch();
    cache.set(guild.id, toMap(invites));
    console.log("📨 " + invites.size + " Einladungen geladen (" + guild.name + ")");
  } catch (e) {
    console.error("❌ Einladungen nicht lesbar:", e.message);
    log(guild.client, "ERROR", "Einladungen nicht lesbar", "Ich kann keine Invites zählen. Bitte gib der Bot-Rolle das Recht **Server verwalten**.\nFehler: " + e.message);
  }
}

function handleInviteCreate(inv) {
  const map = inv.guild && cache.get(inv.guild.id);
  if (map && !map.has(inv.code)) map.set(inv.code, { uses: inv.uses || 0, inviter: inv.inviter, maxUses: inv.maxUses || 0 });
}

// Welcher Invite wurde benutzt? Muss pro Server nacheinander laufen.
async function findUsedInvite(guild) {
  const old = cache.get(guild.id);
  const invites = await guild.invites.fetch();
  const now = toMap(invites);
  cache.set(guild.id, now);
  if (!old) return null;

  const open = (surplus.get(guild.id) || []).filter(function(x) { return Date.now() - x.at < SURPLUS_MS; });
  now.forEach(function(inv, code) {
    const before = old.get(code);
    const inviter = inv.inviter || (before && before.inviter);
    for (let n = before ? before.uses : 0; n < inv.uses; n++) open.push({ code, inviter, at: Date.now() });
  });
  // Links mit begrenzter Nutzung verschwinden, sobald die letzte verbraucht ist
  old.forEach(function(inv, code) {
    if (!now.has(code) && inv.maxUses > 0 && inv.uses === inv.maxUses - 1) open.push({ code, inviter: inv.inviter, at: Date.now() });
  });
  const used = open.shift() || null;
  surplus.set(guild.id, open);
  return used;
}

// ─── Join ─────────────────────────────────────────────────────────────────────

async function handleJoin(member, client) {
  if (member.user.bot) return; // Bots kommen ohne Einladungslink
  const who = "User: " + member.user.tag + " (" + member.id + ")\n";

  let used;
  try {
    used = await withLock("guild:" + member.guild.id, function() { return findUsedInvite(member.guild); });
  } catch (e) {
    return log(client, "ERROR", "Einladung nicht lesbar", who + "Fehlt mir das Recht **Server verwalten**?\nFehler: " + e.message);
  }

  if (!used || !used.inviter) {
    return log(client, "WARN", "Join ohne erkennbaren Einlader", who + "Vermutlich über die Server-URL, Server-Entdeckung oder einen gelöschten Link");
  }
  if (used.inviter.id === member.id) {
    return log(client, "WARN", "Eigener Einladungslink benutzt", who + "Code: " + used.code + "\nZählt nicht als Invite.");
  }

  // Pro Mitglied nacheinander, damit ein schnelles Verlassen den Eintrag schon findet
  const stand = await withLock("member:" + member.id, async function() {
    await saveJoinTrack(member.id, used.inviter.id, used.code);
    try {
      return (await changeInvites(used.inviter.id, function(u) { return { normal: u.normal + 1, betlab: u.betlab }; })).after;
    } catch (e) {
      await deleteJoinTrack(member.id).catch(function() {}); // sonst würde beim Verlassen zu viel abgezogen
      throw e;
    }
  });

  log(client, "JOIN",
    "Mitglied beigetreten",
    "Eingeladen: " + member.user.tag + " (" + member.id + ")\n" +
    "Einlader: " + used.inviter.tag + " (" + used.inviter.id + ")\n" +
    "Code: " + used.code + "\n" +
    "Einlader jetzt: " + stand.normal + " Normal / " + stand.betlab + " Betlab",
    used.inviter
  );
}

// ─── Leave ────────────────────────────────────────────────────────────────────

async function handleLeave(member, client) {
  if (member.user.bot) return;
  await withLock("member:" + member.id, async function() {
    const tracked = await getJoinTrack(member.id);
    if (!tracked) {
      return log(client, "LEAVE", "Mitglied verlassen (kein Einlader bekannt)",
        "User: " + member.user.tag + " (" + member.id + ")\nKein Abzug");
    }

    // Erst löschen, dann abziehen: so wird nie doppelt abgezogen
    await deleteJoinTrack(member.id);
    const stand = (await changeInvites(tracked.inviter_id, function(u) { return { normal: u.normal - 1, betlab: u.betlab }; })).after;

    log(client, "LEAVE",
      "Mitglied verlassen – Invite abgezogen",
      "User: " + member.user.tag + " (" + member.id + ")\n" +
      "Einlader: <@" + tracked.inviter_id + "> (" + tracked.inviter_id + ")\n" +
      "Code: " + tracked.code + "\n" +
      "Aufenthalt: " + Math.floor((Date.now() - new Date(tracked.joined_at).getTime()) / 60000) + " Min\n" +
      "Einlader danach: " + stand.normal + " Normal / " + stand.betlab + " Betlab"
    );
  });
}

// Prüft beim Start mit einer Test-ID, ob Zählen, Abziehen und Merken wirklich klappt
async function selfTest() {
  try {
    await changeInvites("0", function() { return { normal: 0, betlab: 0 }; });
    await changeInvites("0", function(u) { return { normal: u.normal + 1, betlab: u.betlab }; });
    const plus = (await getUser("0")).normal;
    await changeInvites("0", function(u) { return { normal: u.normal - 1, betlab: u.betlab }; });
    const minus = (await getUser("0")).normal;
    await saveJoinTrack("0", "0", "test");
    const track = await getJoinTrack("0");
    await deleteJoinTrack("0");
    const weg = await getJoinTrack("0");
    must(await supabase.from("invites").delete().eq("user_id", "0"), "invites Test löschen");
    const good = plus === 1 && minus === 0 && !!track && track.code === "test" && !weg;
    console.log(good ? "✅ Invites zählen funktioniert" : "❌ Invites zählen funktioniert NICHT (" + [plus, minus, !!track, !weg].join(", ") + ")");
    return good;
  } catch (e) {
    console.error("❌ Invites Selbsttest:", e.message);
    return false;
  }
}

// ─── Permission Check ─────────────────────────────────────────────────────────

function isTeam(i) {
  return i.member && i.member.roles && i.member.roles.cache.has(TEAM_ROLE_ID);
}

// ─── Commands ─────────────────────────────────────────────────────────────────

async function betlabinvites(i) {
  const target = i.options.getUser("user") || i.user;
  const sorted = await getRanking();
  const idx    = sorted.findIndex(function(u) { return u.user_id === target.id; });
  const data   = idx >= 0 ? sorted[idx] : { normal: 0, betlab: 0 };
  const normal = data.normal || 0;
  const betlab = data.betlab || 0;

  return i.reply({
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle("📨 Invites – Übersicht")
        .setDescription(
          "User: **" + target.username + "**\n\n" +
          "👤 **Normal:** " + normal + "\n" +
          "⭐ **BETLAB:** " + betlab + " (zählt doppelt = " + (betlab * 2) + ")\n\n" +
          "🎯 **Gesamtpunkte:** " + points(data) + "\n" +
          "🏆 **Ranking:** " + (points(data) > 0 ? "#" + (idx + 1) : "noch nicht platziert")
        )
        .setImage(IMAGE)
    ],
    flags: 64
  });
}

async function betlabsendbetlab(i) {
  if (!isTeam(i)) {
    log(i.client, "WARN", "Unberechtigter Zugriff",
      "User: " + i.user.tag + " versuchte /betlabsendbetlab ohne Team-Rolle",
      i.user
    );
    return i.reply({ content: "Keine Berechtigung.", flags: 64 });
  }
  
  await i.deferReply({ flags: 64 });
  const user   = i.options.getUser("user");
  const amount = i.options.getInteger("amount");
  const { after } = await changeInvites(user.id, function(u) { return { normal: u.normal, betlab: u.betlab + amount }; });
  
  log(i.client, "INVITE", "Betlab Invites vergeben",
    "User: " + user.tag + " (" + user.id + ")\n" +
    (amount > 0 ? "+" : "") + amount + " Betlab-Invites\n" +
    "Neuer Stand: " + after.normal + " Normal / " + after.betlab + " Betlab",
    i.user
  );
  
  return i.editReply("✅ " + (amount > 0 ? "+" : "") + amount + " Betlab-Invites für **" + user.username + "**. Neuer Stand: " + after.betlab + ".");
}

async function betlabinvitesedit(i) {
  if (!isTeam(i)) {
    log(i.client, "WARN", "Unberechtigter Zugriff",
      "User: " + i.user.tag + " versuchte /betlabinvitesedit ohne Team-Rolle",
      i.user
    );
    return i.reply({ content: "Keine Berechtigung.", flags: 64 });
  }
  
  await i.deferReply({ flags: 64 });
  const user   = i.options.getUser("user");
  const type   = i.options.getString("type");
  const amount = i.options.getInteger("amount");
  const { before } = await changeInvites(user.id, function(u) {
    return type === "normal" ? { normal: amount, betlab: u.betlab } : { normal: u.normal, betlab: amount };
  });
  const oldVal = type === "normal" ? before.normal : before.betlab;
  
  log(i.client, "INVITE", "Invites manuell bearbeitet",
    "User: " + user.tag + " (" + user.id + ")\n" +
    "Typ: " + type + "\n" +
    "Vorher: " + oldVal + " -> Nachher: " + amount,
    i.user
  );
  
  return i.editReply("✅ " + (type === "normal" ? "Normale" : "BETLAB") + " Invites von **" + user.username + "** auf " + amount + " gesetzt (vorher " + oldVal + ").");
}

async function betlabinviteclear(i) {
  if (!isTeam(i)) {
    log(i.client, "WARN", "Unberechtigter Zugriff",
      "User: " + i.user.tag + " versuchte /betlabinviteclear ohne Team-Rolle",
      i.user
    );
    return i.reply({ content: "Keine Berechtigung.", flags: 64 });
  }
  
  await i.deferReply({ flags: 64 });
  const user = i.options.getUser("user");
  const old  = (await changeInvites(user.id, function() { return { normal: 0, betlab: 0 }; })).before;
  
  log(i.client, "INVITE", "Invites zurückgesetzt",
    "User: " + user.tag + " (" + user.id + ")\n" +
    "Vorher: " + old.normal + " Normal / " + old.betlab + " Betlab -> 0 / 0",
    i.user
  );
  
  return i.editReply("✅ Invites von **" + user.username + "** zurückgesetzt.");
}

async function betlabclearchat(i) {
  if (!isTeam(i)) {
    log(i.client, "WARN", "Unberechtigter Zugriff",
      "User: " + i.user.tag + " versuchte /betlabclearchat ohne Team-Rolle",
      i.user
    );
    return i.reply({ content: "Keine Berechtigung.", flags: 64 });
  }
  
  const anzahl = i.options.getInteger("anzahl");
  await i.deferReply({ flags: 64 });
  const deleted = await i.channel.bulkDelete(anzahl, true).catch(function() { return null; });
  
  if (!deleted) return i.editReply("❌ Das hat nicht geklappt. Darf der Bot in diesem Channel Nachrichten verwalten?");
  
  log(i.client, "MOD", "Chat geleert",
    "Channel: #" + i.channel.name + " (" + i.channel.id + ")\n" +
    "Gelöscht: " + deleted.size + " Nachrichten",
    i.user
  );
  
  return i.editReply("✅ " + deleted.size + " Nachrichten gelöscht." + (deleted.size < anzahl ? "\nNachrichten älter als 14 Tage kann Discord nicht auf einmal löschen." : ""));
}

async function betlabsendticketpanel(i) {
  if (!isTeam(i)) {
    log(i.client, "WARN", "Unberechtigter Zugriff",
      "User: " + i.user.tag + " versuchte /betlabsendticketpanel ohne Team-Rolle",
      i.user
    );
    return i.reply({ content: "Keine Berechtigung.", flags: 64 });
  }
  
  const { sendPanel } = require("./tickets");
  await i.deferReply({ flags: 64 });
  await sendPanel(i.channel);
  
  log(i.client, "INFO", "Ticket Panel gesendet",
    "Channel: #" + i.channel.name + " (" + i.channel.id + ")",
    i.user
  );
  
  return i.editReply("Ticket Panel gesendet.");
}

// ─── Command Router ───────────────────────────────────────────────────────────

const COMMANDS = { betlabinvites, betlabsendbetlab, betlabinvitesedit, betlabinviteclear, betlabclearchat, betlabsendticketpanel };

async function handleCommand(i) {
  const fn = COMMANDS[i.commandName];
  if (!fn) return false;
  await fn(i);
  return true;
}

module.exports = { cacheInvites, handleInviteCreate, handleJoin, handleLeave, handleCommand, getRanking, points, selfTest };
