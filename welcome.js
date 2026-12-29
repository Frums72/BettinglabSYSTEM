const { EmbedBuilder } = require("discord.js");
const { log } = require("./logger");

const WELCOME_CHANNEL = "1587541184203456726";
const RULES_CHANNEL = "1496997223962251415";
const START_CHANNEL = "1496996255438471168";
const TICKET_CHANNEL = "1496997821637853337";
const COLOR = 0xE67E22;

function buildWelcome(member) {
  const nr = member.guild.memberCount;
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle("🏟️ Willkommen bei Bettinglab!")
    .setDescription(
      `Hey ${member}, schön, dass du da bist!\n` +
      `Du bist unsere **Nummer ${nr}** im Team von **Bettinglab**!\n\n` +
      `🥅 **Dein Spielplan:**\n` +
      `> 🔓 Starte hier zum Freischalten: <#${START_CHANNEL}>\n` +
      `> 📜 Lies dir die Regeln durch: <#${RULES_CHANNEL}>\n` +
      `> 🤝 **Fair Play** gilt für alle unsere Mitglieder!\n` +
      `> 💬 Sag **Hallo** und stell dich kurz vor, so sind wir bei uns familiär!\n` +
      `> ⚽ Diskutiere über **Spiele, Tipps & Transfers**!\n` +
      `> 🎫 Bei Fragen hilft dir unser **Support-Team**: <#${TICKET_CHANNEL}>`
    )
    .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
    .setFooter({ text: `Bettinglab • Mitglied #${nr}` });
  return { content: `${member}`, embeds: [embed], allowedMentions: { users: [member.id] } };
}

// Öffentliche Willkommensnachricht bei jedem Beitritt (keine Bots)
async function sendWelcome(member, client) {
  if (member.user.bot) return;
  try {
    const ch = await client.channels.fetch(WELCOME_CHANNEL);
    await ch.send(buildWelcome(member));
  } catch (e) {
    console.error("❌ Willkommensnachricht Fehler:", e.message);
    log(client, "ERROR", "Willkommensnachricht konnte nicht gesendet werden", e.message);
  }
}

module.exports = { sendWelcome };
