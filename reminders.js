const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");
const { fetchAll } = require("./store");

const REMINDER_HOUR = 18; // 18:00 Uhr deutsche Zeit

// ───────────────────────── An-/Abmelden ─────────────────────────
// Wer abgemeldet ist, steht in der Datenbank. Bevorzugt in "reminder_optout"; fehlt diese Tabelle,
// wird die vorhandene Tabelle "ticket_counters" mitbenutzt (category = "erinnerung-aus:<User-ID>").
// Gelesen wird immer aus beiden, damit nichts verloren geht, wenn die Tabelle später dazukommt.
const PREFIX = "erinnerung-aus:";
const STORES = [
  {
    name: "reminder_optout",
    add: id => supabase.from("reminder_optout").upsert({ user_id: id }),
    remove: id => supabase.from("reminder_optout").delete().eq("user_id", id),
    list: () => supabase.from("reminder_optout").select("user_id"),
    id: r => String(r.user_id)
  },
  {
    name: "ticket_counters",
    add: async id => {
      await supabase.from("ticket_counters").delete().eq("category", PREFIX + id); // keine doppelten Einträge
      return supabase.from("ticket_counters").insert({ category: PREFIX + id, next_number: 1 });
    },
    remove: id => supabase.from("ticket_counters").delete().eq("category", PREFIX + id),
    list: () => supabase.from("ticket_counters").select("category").like("category", PREFIX + "%"),
    id: r => r.category.slice(PREFIX.length)
  }
];

// true, wenn die Tabelle gar nicht existiert (im Unterschied zu einer Störung)
function missing(error) {
  return !!error && (error.code === "PGRST205" || error.code === "42P01");
}

async function setOptOut(userId, off) {
  let ok = false;
  for (const s of STORES) {
    const { error } = off ? await s.add(userId) : await s.remove(userId);
    if (!error) {
      ok = true;
      if (off) return true;
    } else if (!missing(error)) {
      console.error(`❌ Erinnerung speichern (${s.name}):`, error.message);
      if (!off) return false; // sonst bliebe jemand trotz "an" abgemeldet
    }
  }
  return ok;
}

async function getOptOutSet() {
  const ids = new Set();
  let ok = false;
  for (const s of STORES) {
    const { data, error } = await s.list();
    if (!error) {
      ok = true;
      (data || []).forEach(r => ids.add(s.id(r)));
    } else if (!missing(error)) {
      console.error(`❌ Erinnerungen lesen (${s.name}):`, error.message);
      return null; // Störung -> lieber nichts senden als jemanden zu nerven
    }
  }
  return ok ? ids : null;
}

// Prüft beim Start, ob An- und Abmelden wirklich funktioniert (mit einer Test-ID)
async function selfTest() {
  try {
    const on = await setOptOut("0", true);
    const list = await getOptOutSet();
    const off = await setOptOut("0", false);
    const after = await getOptOutSet();
    const good = on && off && !!list && list.has("0") && !!after && !after.has("0");
    console.log(good ? "✅ /erinnerung an/aus funktioniert" : `❌ /erinnerung an/aus funktioniert NICHT (an:${off} aus:${on})`);
    return good;
  } catch (e) {
    console.error("❌ /erinnerung Selbsttest:", e.message);
    return false;
  }
}

const MSG_OFF = "🔕 Erinnerungen **ausgeschaltet**. Du bekommst keine DMs mehr.\nWieder einschalten: `/erinnerung modus:an`";
const MSG_ON = "🔔 Erinnerungen **eingeschaltet**. Du bekommst täglich um 18:00 Uhr eine DM, wenn dein Daily Spin bereit ist.\nAusschalten: `/erinnerung modus:aus`";
const MSG_ERR = "❌ Das hat gerade nicht geklappt. Bitte versuche es später nochmal oder melde dich beim Team.";

async function handleReminderCommand(i) {
  const off = i.options.getString("modus") === "aus";
  const ok = await setOptOut(i.user.id, off);
  return i.reply({ content: ok ? (off ? MSG_OFF : MSG_ON) : MSG_ERR, flags: 64 });
}

async function handleReminderButton(i) {
  const off = i.customId === "reminder_off";
  await i.deferReply();
  const ok = await setOptOut(i.user.id, off);
  return i.editReply({ content: ok ? (off ? MSG_OFF : MSG_ON) : MSG_ERR });
}

// ───────────────────────── Versand ─────────────────────────
async function sendReminders(client) {
  console.log("🔔 Sende Erinnerungen (18:00 Uhr)...");
  const now = new Date();
  let sentCount = 0;

  const optOut = await getOptOutSet();
  if (!optOut) return;

  // Nur Mitglieder des Servers (keine Bots, keine ehemaligen Mitglieder)
  const memberIds = new Set();
  for (const guild of client.guilds.cache.values()) {
    // Bremst Discord das Laden aus, reicht der Speicher (er wird beim Start einmal komplett geladen)
    const members = await guild.members.fetch().catch(() => guild.members.cache);
    members.forEach(m => { if (!m.user.bot) memberIds.add(m.id); });
  }

  const users = await fetchAll("levels", "user_id", "user_id");

  for (const u of users) {
    const uid = u.user_id;
    if (!memberIds.has(uid) || optOut.has(uid)) continue;

    try {
      // Nur wer den Daily Spin schon mal benutzt hat und bei dem er wieder bereit ist
      const { data: spin } = await supabase.from("daily_spin").select("*").eq("user_id", uid).maybeSingle();
      if (!spin || !spin.last_spin) continue;

      const hoursSince = (now - new Date(spin.last_spin)) / 3600000;
      let line;
      if (hoursSince >= 24) {
        line = "🎰 **Daily Spin** ist bereit – dreh kostenlos mit `/betlabspin`!";
      } else if (hoursSince >= 20) {
        const left = 24 - hoursSince;
        line = `🎰 **Daily Spin** ist in ${Math.floor(left)}h ${Math.ceil((left % 1) * 60)}min bereit.`;
      } else {
        continue;
      }

      const user = await client.users.fetch(uid);
      const embed = new EmbedBuilder()
        .setColor(0xF1C40F)
        .setTitle("🔔 Erinnerung – gratis Coins!")
        .setDescription(
          `Hey ${user.username}! 👋\n\n${line}\n\n` +
          `🔕 Keine Erinnerungen mehr? Drück unten auf den Button oder nutze \`/erinnerung modus:aus\`.\n` +
          `🔔 Wieder einschalten geht jederzeit mit \`/erinnerung modus:an\`.`
        )
        .setThumbnail(user.displayAvatarURL())
        .setFooter({ text: "BetLab System" })
        .setTimestamp();

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("reminder_off").setLabel("🔕 Erinnerungen ausschalten").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("reminder_on").setLabel("🔔 Einschalten").setStyle(ButtonStyle.Success)
      );

      await user.send({ embeds: [embed], components: [row] });
      sentCount++;
    } catch (e) {
      console.log(`⚠️ Konnte ${uid} nicht erreichen:`, e.message);
    }

    await new Promise(r => setTimeout(r, 1000)); // Discord nicht fluten
  }

  if (sentCount > 0) {
    log(client, "INFO", "Erinnerungen gesendet", `${REMINDER_HOUR}:00 Uhr Reminder verschickt\nEmpfänger: ${sentCount} User`);
  }
  console.log(`🔔 Reminder fertig: ${sentCount} DMs gesendet`);
}

// Millisekunden bis zum nächsten 18:00 Uhr deutscher Zeit
function msUntilNextReminder() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const get = t => parseInt(parts.find(p => p.type === t).value, 10);
  const nowSec = get("hour") * 3600 + get("minute") * 60 + get("second");
  let diff = REMINDER_HOUR * 3600 - nowSec;
  if (diff <= 5) diff += 86400;
  return diff * 1000;
}

function startReminderSystem(client) {
  function scheduleNext() {
    const delay = msUntilNextReminder();
    console.log(`🔔 Nächste Erinnerung in ${Math.floor(delay / 3600000)}h ${Math.floor((delay / 60000) % 60)}min (18:00 Uhr deutsche Zeit)`);
    setTimeout(async () => {
      try { await sendReminders(client); } catch (e) { console.error("Reminder Fehler:", e); }
      scheduleNext();
    }, delay);
  }
  scheduleNext();
  selfTest();
}

module.exports = { startReminderSystem, selfTest, setOptOut, getOptOutSet, handleReminderCommand, handleReminderButton };
