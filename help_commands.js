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
        value: "`/betlabspin` - Daily Spin (gratis!)\n`/erinnerung <an/aus>` - Tägliche Erinnerungs-DM (18:00 Uhr) ein-/ausschalten\nDaily Rewards: automatisch bei deiner ersten Nachricht des Tages (per DM, 7-Tage-Streak)",
        inline: false
      },
      {
        name: "📨 INVITES & PROOFS",
        value: "`/betlabinvites [user]` - Invites, Punkte und Platz\n`/betlabranking Invites` - Top 5 Einlader\n`/betlabproof <text> [bild]` - Proof posten (BetLab-Rolle)",
        inline: false
      },
      {
        name: "💸 STEUER & JACKPOT",
        value: "**Auf Gewinne geht 1% Steuer in den Topf.**\nDamit bist du automatisch beim **Weekly Jackpot** dabei!\n\n💰 Aktueller Stand: `/betlabstats`\n🎰 Auslosung: jeden Montag 08:00 Uhr in <#1505213996276645980>",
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
        name: "📨 INVITES",
        value: "`/betlabsendbetlab <user> <amount>` - Betlab-Invites vergeben\n`/betlabinvitesedit <user> <type> <amount>` - Invites setzen\n`/betlabinviteclear <user>` - Invites zurücksetzen",
        inline: false
      },
      {
        name: "🛡️ MODERATION",
        value: "`/betlabwarn` - Verwarnen (per DM)\n`/betlabtimeout` / `/betlabuntimeout` - Timeout geben/aufheben\n`/betlabkick` / `/betlabban` / `/betlabunban`\n`/betlabclearchat <anzahl>` - Nachrichten löschen",
        inline: false
      },
      {
        name: "🎫 TICKETS & EMBEDS",
        value: "`/betlabsendticketpanel` - Ticket-Panel senden\n`/betlabsend` - Embed Builder",
        inline: false
      },
      {
        name: "🎁 GIVEAWAYS",
        value: "`/giveaway <gewinn> [dauer] [rolle] [mindest_level] [channel]` - Giveaway starten (im aktuellen Channel)\n\n**Beispiele:**\n`/giveaway gewinn:500 dauer:60`\n`/giveaway gewinn:Nitro dauer:120 rolle:@VIP`",
        inline: false
      },
      {
        name: "📊 SYSTEMS",
        value: "**Automatische Systeme:**\n• Weekly Jackpot (Montag 08:00 Uhr)\n• Erinnerungen (täglich 18:00 Uhr)",
        inline: false
      }
    )
    .setThumbnail("https://s1.directupload.eu/images/260424/twd9ydz3.jpg")
    .setFooter({ text: "Team Only" })
    .setTimestamp();
  
  return i.reply({ embeds: [embed], flags: 64 });
}

module.exports = { helpCommand, teamhelpCommand };
