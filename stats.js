// ================= CONFIG =================
const CATEGORY_ID      = "1496986849372143827";
const MEMBER_CHANNEL   = "1496987357230923796";
const BETLAB_CHANNEL   = "1496989929765339296";

const ROLE_BETLAB      = "963871826637905991";
const ROLE_MEMBER      = "963867044376371320";

// Discord erlaubt nur ca. 2 Namensänderungen pro Channel in 10 Minuten.
// Darum wird die Aktualisierung gebündelt: höchstens alle 5 Minuten.
const MIN_INTERVAL_MS  = 5 * 60 * 1000;

const { log } = require("./logger");

const pending     = new Map(); // guildId -> Timer (geplante Aktualisierung)
const lastRun     = new Map(); // guildId -> Zeitpunkt der letzten Aktualisierung
const fetchedOnce = new Set(); // Guilds, deren Mitglieder schon geladen wurden

async function runUpdate(guild, client) {
  try {
    // Mitglieder nur EINMAL pro Start laden. Danach hält Discord den Cache
    // über die Events (GuildMembers-Intent) von selbst aktuell.
    // Jedes erneute fetch() löst das "opcode 8 rate limited" aus.
    if (!fetchedOnce.has(guild.id)) {
      await guild.members.fetch();
      fetchedOnce.add(guild.id);
    }

    const members = guild.members.cache.filter(function(m) {
      return !m.user.bot && m.roles.cache.has(ROLE_MEMBER);
    });

    const betlab = guild.members.cache.filter(function(m) {
      return !m.user.bot && m.roles.cache.has(ROLE_BETLAB);
    });

    const memberCount = members.size;
    const betlabCount = betlab.size;

    const memberChannel = guild.channels.cache.get(MEMBER_CHANNEL);
    const betlabChannel = guild.channels.cache.get(BETLAB_CHANNEL);

    let updated = false;

    if (memberChannel) {
      const newName = "MEMBER: " + memberCount;
      if (memberChannel.name !== newName) {
        await memberChannel.setName(newName).catch(function(e) {
          console.error("Stats: Member-Channel konnte nicht umbenannt werden:", e && e.message ? e.message : e);
        });
        updated = true;
      }
    }

    if (betlabChannel) {
      const newName = "[BETLAB]: " + betlabCount;
      if (betlabChannel.name !== newName) {
        await betlabChannel.setName(newName).catch(function(e) {
          console.error("Stats: Betlab-Channel konnte nicht umbenannt werden:", e && e.message ? e.message : e);
        });
        updated = true;
      }
    }

    // Logging nur wenn tatsächlich upgedatet wurde (nicht bei jedem Join/Leave)
    if (updated && client) {
      log(client, "STATS", "Stats aktualisiert",
        "Member: " + memberCount + "\n" +
        "Betlab: " + betlabCount
      );
    }

  } catch (e) {
    console.error("Stats Fehler:", e && e.message ? e.message : e);
    if (client) {
      log(client, "ERROR", "Stats Update fehlgeschlagen", e && e.message ? e.message : String(e));
    }
  }
}

// Wird bei jedem Join/Leave/Member-Update aufgerufen, plant aber nur
// EINE Aktualisierung ein (frühestens MIN_INTERVAL_MS nach der letzten).
function updateStats(guild, client) {
  if (pending.has(guild.id)) return Promise.resolve();

  const since = Date.now() - (lastRun.get(guild.id) || 0);
  const wait  = Math.max(0, MIN_INTERVAL_MS - since) + 2000;

  const timer = setTimeout(function() {
    pending.delete(guild.id);
    lastRun.set(guild.id, Date.now());
    runUpdate(guild, client);
  }, wait);

  pending.set(guild.id, timer);
  return Promise.resolve();
}

module.exports = { updateStats };
