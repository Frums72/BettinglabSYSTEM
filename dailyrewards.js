const { EmbedBuilder } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");
const { must, change } = require("./store");

const DAILY_REWARDS = [
  { day: 1, coins: 5, xp: 50, boost: 0, boostHours: 0 },
  { day: 2, coins: 8, xp: 75, boost: 0, boostHours: 0 },
  { day: 3, coins: 10, xp: 100, boost: 10, boostHours: 2 },
  { day: 4, coins: 15, xp: 150, boost: 0, boostHours: 0 },
  { day: 5, coins: 20, xp: 200, boost: 15, boostHours: 3 },
  { day: 6, coins: 25, xp: 250, boost: 0, boostHours: 0 },
  { day: 7, coins: 50, xp: 500, boost: 25, boostHours: 6 }
];

// Datum (YYYY-MM-DD) in deutscher Zeit
const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });
function berlinDay(date) { return dayFmt.format(date); }
function dayDiff(a, b) { return Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000); }

// userId -> Datum, für das schon geprüft wurde (spart Datenbank-Abfragen)
const checkedDay = new Map();

// Wird bei jeder Nachricht aufgerufen. Bei der ersten Nachricht des Tages gibt es die Belohnung automatisch + Info per DM.
async function autoDailyReward(msg) {
  if (!msg.author || msg.author.bot || !msg.guild) return;
  const uid = msg.author.id;
  const now = new Date();
  const today = berlinDay(now);

  if (checkedDay.get(uid) === today) return;
  checkedDay.set(uid, today); // sofort setzen, damit parallele Nachrichten nicht doppelt auszahlen

  try {
    const daily = must(await supabase.from("daily_rewards").select("*").eq("user_id", uid).maybeSingle(), "daily_rewards");
    const lastDay = daily && daily.last_claim ? berlinDay(new Date(daily.last_claim)) : null;
    if (lastDay === today) return; // heute schon bekommen

    const continued = lastDay && dayDiff(today, lastDay) === 1;
    const day = continued ? ((daily.streak || 0) % 7) + 1 : 1;
    const reward = DAILY_REWARDS[day - 1];
    const newStreak = day === 7 ? 0 : day;

    const { error: dErr } = await supabase.from("daily_rewards").upsert({ user_id: uid, streak: newStreak, last_claim: now.toISOString() });
    if (dErr) { console.error("Daily Reward speichern:", dErr.message); checkedDay.delete(uid); return; }

    const set = reward.boost > 0 ? {
      xp_boost: reward.boost,
      xp_boost_until: new Date(now.getTime() + reward.boostHours * 3600 * 1000).toISOString()
    } : {};
    let res;
    try {
      res = await change(uid, { coins: reward.coins, xp: reward.xp, set });
    } catch (e) {
      // Belohnung kam nicht an: Tag wieder freigeben, damit die nächste Nachricht es erneut versucht
      await supabase.from("daily_rewards").upsert({ user_id: uid, streak: (daily && daily.streak) || 0, last_claim: (daily && daily.last_claim) || null });
      throw e;
    }
    await require("./levels").afterChange(msg.client, msg.member, msg.author, res);

    let desc = `**Tag ${day} von 7**\n\n🪙 **+${reward.coins} Coins**\n✨ **+${reward.xp} XP**`;
    if (reward.boost > 0) desc += `\n⚡ **+${reward.boost}% XP Boost** (${reward.boostHours}h aktiv!)`;
    if (day === 7) desc += "\n\n🎊 **7-Tage-Serie abgeschlossen!** Morgen startet eine neue.";
    else desc += `\n\n**Morgen:** Tag ${day + 1} – schreib einfach wieder eine Nachricht, dann bekommst du ihn automatisch!`;

    const embed = new EmbedBuilder()
      .setColor(0x57F287)
      .setTitle("🎁 Deine tägliche Belohnung!")
      .setDescription(desc)
      .setFooter({ text: "Automatisch bei deiner ersten Nachricht des Tages" });

    log(msg.client, "SUCCESS", "Daily Reward (auto)", `User: ${msg.author.tag}\nTag: ${day}`, msg.author);
    await msg.author.send({ embeds: [embed] }).catch(() => {}); // DMs aus? Belohnung ist trotzdem gutgeschrieben
  } catch (e) {
    console.error("Daily Reward Fehler:", e);
    checkedDay.delete(uid);
  }
}

module.exports = { autoDailyReward };
