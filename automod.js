// ─── automod.js ───────────────────────────────────────────────────────────────
// Spam- und Link-Schutz. Kein Drittanbieter noetig.

const { log } = require("./logger");

const TICKET_CATEGORY = "1496997563637698580"; // in Tickets sind normale Links erlaubt

// ─── Config ───────────────────────────────────────────────────────────────────

// Rollen-IDs die vom Automod ausgenommen sind (Team etc.)
const EXEMPT_ROLES = ["963870711678640188"];

// Spam: wie viele Nachrichten in wie vielen Sekunden?
const SPAM_THRESHOLD = 5;   // Nachrichten
const SPAM_WINDOW_MS = 5000; // 5 Sekunden

// Timeout-Dauer bei Verstoessen (Millisekunden)
const TIMEOUT_SPAM_MS  = 5  * 60 * 1000; // 5 Min
const TIMEOUT_LINKS_MS = 10 * 60 * 1000; // 10 Min

// Link-/Invite-Pattern
const LINK_PATTERN   = /https?:\/\/\S+|www\.\S+/i;
const INVITE_PATTERN = /discord\.gg\/\S+|discord(app)?\.com\/invite\/\S+/i;
// GIFs aus der Discord-Auswahl sind auch Links
const GIF_PATTERN    = /https?:\/\/(www\.|media\.|c\.)?(tenor|giphy)\.com\/\S+/gi;

// Kanaele in denen Links erlaubt sind (Channel-IDs)
const LINK_ALLOWED_CHANNELS = [];

// ─── State ────────────────────────────────────────────────────────────────────

// userId -> [timestamp, timestamp, ...]
const spamTracker = new Map();

// FIX: Cleanup alle 15s statt 60s (verhindert RAM-Probleme bei vielen Usern)
setInterval(function() {
  const now = Date.now();
  const limit = 1000; // Max 1000 User im Tracker
  
  // Alte Eintraege entfernen
  spamTracker.forEach(function(times, userId) {
    const recent = times.filter(function(t) { return now - t < SPAM_WINDOW_MS; });
    if (recent.length === 0) {
      spamTracker.delete(userId);
    } else {
      spamTracker.set(userId, recent);
    }
  });
  
  // Wenn Map zu gross: aelteste Eintraege loeschen
  if (spamTracker.size > limit) {
    const entries = Array.from(spamTracker.entries());
    const toDelete = entries
      .sort(function(a, b) {
        const aOldest = Math.min(...a[1]);
        const bOldest = Math.min(...b[1]);
        return aOldest - bOldest;
      })
      .slice(0, spamTracker.size - limit);
    
    toDelete.forEach(function(entry) {
      spamTracker.delete(entry[0]);
    });
  }
}, 15000); // 15 Sekunden

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isExempt(member) {
  if (!member) return false;
  for (const roleId of EXEMPT_ROLES) {
    if (member.roles.cache.has(roleId)) return true;
  }
  return false;
}

// Löscht die Nachricht und gibt einen Timeout. Gelöscht wird auch dann, wenn der Timeout nicht klappt.
async function punish(message, member, durationMs, reason) {
  const client = message.client;
  const min = Math.round(durationMs / 60000);
  await message.delete().catch(function() {});
  let failed = null;
  try { await member.timeout(durationMs, reason); } catch (e) { failed = e.message; }

  message.channel.send({
    content: failed ? "<@" + member.id + ">, deine Nachricht wurde gelöscht: **" + reason + "**"
      : "<@" + member.id + "> hat einen Timeout von " + min + " Min bekommen: **" + reason + "**"
  }).then(function(msg) {
    setTimeout(function() { msg.delete().catch(function() {}); }, 8000);
  }).catch(function() {});

  log(client, "MOD", "Automod - " + reason,
    "User: " + member.user.tag + " (" + member.user.id + ")\n" +
    "Channel: #" + message.channel.name + "\n" +
    "Timeout: " + (failed ? "nicht möglich (" + failed + ")" : min + " Min") + "\n" +
    "Nachricht: " + message.content.substring(0, 200)
  );
}

// ─── Main Handler ─────────────────────────────────────────────────────────────

// Gibt true zurück, wenn die Nachricht gelöscht wurde. edited = Nachricht wurde nur bearbeitet (kein Spam-Zähler).
async function handleMessage(message, client, edited) {
  if (!message.guild || !message.author || message.author.bot) return false;
  const member = message.member;
  if (!member || isExempt(member)) return false;

  const content = message.content || "";

  if (INVITE_PATTERN.test(content)) {
    await punish(message, member, TIMEOUT_LINKS_MS, "Discord Invite-Link");
    return true;
  }

  const linksOk = LINK_ALLOWED_CHANNELS.includes(message.channel.id) || message.channel.parentId === TICKET_CATEGORY;
  if (!linksOk && LINK_PATTERN.test(content.replace(GIF_PATTERN, ""))) {
    await punish(message, member, TIMEOUT_LINKS_MS, "Kein Link-Posting erlaubt");
    return true;
  }
  if (edited) return false;

  const now = Date.now();
  const recent = (spamTracker.get(message.author.id) || []).filter(function(t) { return now - t < SPAM_WINDOW_MS; });
  recent.push(now);
  spamTracker.set(message.author.id, recent);
  if (recent.length >= SPAM_THRESHOLD) {
    spamTracker.delete(message.author.id);
    await punish(message, member, TIMEOUT_SPAM_MS, "Spam");
    return true;
  }
  return false;
}

module.exports = { handleMessage };
