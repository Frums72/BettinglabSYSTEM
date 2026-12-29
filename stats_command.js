const { EmbedBuilder } = require("discord.js");
const supabase = require("./db");
const { getActiveQuests } = require("./quests");

async function betlabstats(i) {
  await i.deferReply({ flags: 64 });
  
  const uid = i.user.id;
  
  // Level Daten
  const { data: lvl } = await supabase.from("levels").select("*").eq("user_id", uid).single();
  
  if (!lvl) {
    return i.editReply({ content: "❌ Du hast noch keine Daten!", flags: 64 });
  }
  
  // XP für nächstes Level
  const { getXpForLevel } = require("./levels");
  const xpNeeded = getXpForLevel(lvl.level + 1);
  
  let desc = `## 💰 COINS & XP\n`;
  desc += `• **Coins:** ${lvl.coins.toLocaleString()}\n`;
  desc += `• **Level:** ${lvl.level} (XP: ${lvl.xp}/${xpNeeded})\n`;
  desc += `• **Total XP:** ${lvl.total_xp.toLocaleString()}\n\n`;
  
  // Daily Rewards
  const { data: daily } = await supabase.from("daily_rewards").select("*").eq("user_id", uid).single();
  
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
  const { data: spin } = await supabase.from("daily_spin").select("*").eq("user_id", uid).single();
  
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
  
  // Quests
  const quests = await getActiveQuests(true);
  if (quests.length > 0) {
    const { data: rows } = await supabase.from("daily_quest_progress").select("*").eq("user_id", uid).in("quest_id", quests.map(q => q.id));
    const byId = new Map((rows || []).map(p => [p.quest_id, p]));
    const done = quests.filter(q => byId.get(q.id)?.completed).length;
    
    desc += `## 📋 DAILY QUESTS (${done}/${quests.length})\n`;
    for (const q of quests) {
      const p = byId.get(q.id);
      desc += `${p?.completed ? "✅" : "⏳"} ${q.description} (${p?.progress || 0}/${q.requirement})\n`;
    }
  }
  
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("📊 DEINE KOMPLETTE STATISTIK")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({ text: "BetLab Stats" })
    .setTimestamp();
  
  return i.editReply({ embeds: [embed] });
}

module.exports = { betlabstats };
