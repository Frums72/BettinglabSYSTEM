const { EmbedBuilder } = require("discord.js");

async function helpCommand(i) {
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("📚 BETLAB COMMANDS")
    .setDescription("**Alle verfügbaren Commands für dich!**")
    .addFields(
      {
        name: "💰 COINS & LEVEL",
        value: "`/betlabcoins` - Deine Coins anzeigen\n`/betlabxp` - Deine XP & Level\n`/betlabstats` - Komplette Statistik\n`/betlabranking <type>` - Top 5 Rankings",
        inline: false
      },
      {
        name: "🎰 GAMBLING GAMES",
        value: "`/betlabcoinflip <anzahl>` - Münzwurf\n`/betlabdice <anzahl> <zahl>` - Würfel raten\n`/betlabblackjack <anzahl>` - Blackjack spielen\n`/betlabhighlow <anzahl>` - Zahlen-Streak Game\n`/betlabrace <anzahl>` - Tier-Rennen",
        inline: false
      },
      {
        name: "🎁 DAILY BELOHNUNGEN",
        value: "`/betlabspin` - Daily Spin (gratis!)\n`/erinnerung <an/aus>` - Tägliche Erinnerungs-DM (18:00 Uhr) ein-/ausschalten\nDaily Rewards: automatisch bei deiner ersten Nachricht des Tages (per DM, 7-Tage-Streak)\n`Siehe #quests` - Daily & Weekly Quests",
        inline: false
      },
      {
        name: "💸 STEUER & JACKPOT",
        value: "**Jedes Gambling zahlt 1% Steuer!**\nDafür nimmst du automatisch am **Weekly Jackpot** teil!\n\n📍 Siehe <#1505213996276645980> für aktuellen Stand\n🎰 Auslosung: Jeden Montag 08:00 Uhr",
        inline: false
      }
    )
    .setThumbnail("https://s1.directupload.eu/images/260424/twd9ydz3.jpg")
    .setFooter({ text: "BetLab - Dein Gamification Bot" })
    .setTimestamp();
  
  return i.reply({ embeds: [embed], flags: 64 });
}

async function teamhelpCommand(i) {
  // Team Check
  if (!i.member.roles.cache.has("963870711678640188")) {
    return i.reply({ content: "❌ Keine Berechtigung.", flags: 64 });
  }
  
  const embed = new EmbedBuilder()
    .setColor(0xED4245)
    .setTitle("🛠️ TEAM COMMANDS")
    .setDescription("**Alle Admin/Team Commands**")
    .addFields(
      {
        name: "⚙️ USER MANAGEMENT",
        value: "`/betlabeditcoins <user> <anzahl>` - Coins setzen\n`/betlabeditxp <user> <xp>` - Total XP setzen",
        inline: false
      },
      {
        name: "🎁 GIVEAWAYS",
        value: "`/giveaway <gewinn> [dauer] [rolle] [mindest_level] [channel]` - Giveaway starten (im aktuellen Channel)\n\n**Beispiele:**\n`/giveaway gewinn:500 dauer:60`\n`/giveaway gewinn:Nitro dauer:120 rolle:@VIP`",
        inline: false
      },
      {
        name: "📊 SYSTEMS",
        value: "**Automatische Systeme:**\n• Weekly Jackpot (Montag 08:00 UTC)\n• Quest Reset (täglich/wöchentlich)\n• Erinnerungen (täglich 18:00 Uhr)",
        inline: false
      }
    )
    .setThumbnail("https://s1.directupload.eu/images/260424/twd9ydz3.jpg")
    .setFooter({ text: "Team Only" })
    .setTimestamp();
  
  return i.reply({ embeds: [embed], flags: 64 });
}

module.exports = { helpCommand, teamhelpCommand };
