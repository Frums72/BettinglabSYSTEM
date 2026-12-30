const { EmbedBuilder } = require("discord.js");
const supabase = require("./db");
const { must, getUser, getXpForLevel } = require("./store");

async function betlabstats(i) {
  const uid = i.user.id;
  const lvl = await getUser(uid);
  const xpText = lvl.level >= 100 ? "MAX" : `${lvl.xp}/${getXpForLevel(lvl.level + 1)}`;
  
  let desc = `## 💰 COINS & XP\n`;
  desc += `• **Coins:** ${lvl.coins.toLocaleString("de-DE")}\n`;
  desc += `• **Level:** ${lvl.level} (XP: ${xpText})\n`;
  desc += `• **Total XP:** ${lvl.total_xp.toLocaleString("de-DE")}\n\n`;
  
  // Daily Rewards
  const daily = must(await supabase.from("daily_rewards").select("*").eq("user_id", uid).maybeSingle(), "daily_rewards");
  
  if (daily) {
    desc += `## 🎁 DAILY REWARDS\n`;
    desc += `• **Streak:** ${daily.streak} Tage\n`;
    
    // Belohnung gibt es 1x pro Kalendertag (deutsche Zeit) bei der ersten Nachricht
    const day = d => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d);
    const claimedToday = daily.last_claim && day(new Date(daily.last_claim)) === day(new Date());
    desc += `• **Nächste Belohnung:** ${claimedToday ? "morgen bei deiner ersten Nachricht" : "✅ bei deiner nächsten Nachricht"}\n`;
    desc += `\n`;
  }
  
  // Daily Spin
  const spin = must(await supabase.from("daily_spin").select("*").eq("user_id", uid).maybeSingle(), "daily_spin");
  
  desc += `## 🎰 DAILY SPIN\n`;
  
  if (spin && spin.last_spin) {
    const lastSpin = new Date(spin.last_spin);
    const nextSpin = new Date(lastSpin);
    nextSpin.setHours(nextSpin.getHours() + 24);
    const now = new Date();
    const diff = nextSpin - now;
    
    if (diff > 0) {
      const hours = Math.floor(diff / 1000 / 60 / 60);
      const minutes = Math.floor((diff / 1000 / 60) % 60);
      desc += `• **Nächster Spin:** in ${hours}h ${minutes}min\n`;
    } else {
      desc += `• **Nächster Spin:** ✅ Verfügbar!\n`;
    }
  } else {
    desc += `• **Nächster Spin:** ✅ Verfügbar!\n`;
  }
  desc += `\n`;
  
  desc += `## 🎟️ WEEKLY JACKPOT\n• **Im Topf:** ${(await require("./jackpot").getJackpotTotal()).toLocaleString("de-DE")} Coins\n• **Ziehung:** Montag 08:00 Uhr\n`;
  
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("📊 DEINE KOMPLETTE STATISTIK")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({ text: "BetLab Stats" })
    .setTimestamp();
  
  return i.reply({ embeds: [embed], flags: 64 });
}

module.exports = { betlabstats };
