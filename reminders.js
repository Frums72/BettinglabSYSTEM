const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");

const REMINDER_HOUR = 18; // 18:00 Uhr deutsche Zeit

// ───────────────────────── An-/Abmelden ─────────────────────────
// Tabelle "reminder_optout" (user_id). Wer dort steht, bekommt keine Erinnerung.
async function setOptOut(userId, off) {
  if (off) {
    const { error } = await supabase.from("reminder_optout").upsert({ user_id: userId });
    return !error;
  }
  const { error } = await supabase.from("reminder_optout").delete().eq("user_id", userId);
  return !error;
}

async function getOptOutSet() {
  const { data, error } = await supabase.from("reminder_optout").select("user_id");
  if (error) {
    console.error("❌ reminder_optout lesen:", error.message);
    return null; // Tabelle fehlt/Fehler -> lieber nichts senden als jemanden zu nerven
  }
  return new Set((data || []).map(r => r.user_id));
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
  const ok = await setOptOut(i.user.id, off);
  return i.reply({ content: ok ? (off ? MSG_OFF : MSG_ON) : MSG_ERR });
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
    const members = await guild.members.fetch().catch(() => null);
    if (members) members.forEach(m => { if (!m.user.bot) memberIds.add(m.id); });
  }

  const { data: users } = await supabase.from("levels").select("user_id");
  if (!users) return;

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
          `Hey ${user.username}! 👋\n\n${line}\n\n📋 Vergiss auch deine **Daily Quests** nicht – dafür gibt es extra Belohnungen!\n\n` +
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
}

module.exports = { startReminderSystem, handleReminderCommand, handleReminderButton };
