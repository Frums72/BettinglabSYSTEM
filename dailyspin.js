const { EmbedBuilder, ButtonBuilder, ActionRowBuilder, ButtonStyle } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");
const { must, change } = require("./store");

const SPIN_REWARDS = [
  { coins: 5, chance: 30, emoji: "🟢" },
  { coins: 10, chance: 25, emoji: "🔵" },
  { coins: 15, chance: 20, emoji: "🟡" },
  { coins: 25, chance: 15, emoji: "🟠" },
  { coins: 35, chance: 7, emoji: "🟣" },
  { coins: 50, chance: 3, emoji: "🔴" }
];

const spinning = new Set(); // läuft gerade (gegen Doppelklicks)

// null = darf drehen, sonst der Text mit der Wartezeit
async function waitText(uid) {
  const row = must(await supabase.from("daily_spin").select("*").eq("user_id", uid).maybeSingle(), "daily_spin");
  const left = row && row.last_spin ? new Date(row.last_spin).getTime() + 24 * 3600000 - Date.now() : 0;
  if (left <= 0) return null;
  return `❌ Du hast heute bereits gedreht!\n⏰ **Nächster Spin in:** ${Math.floor(left / 3600000)}h ${Math.floor(left / 60000) % 60}min`;
}

async function betlabspin(i) {
  const wait = await waitText(i.user.id);
  if (wait) {
    await i.deleteReply(); // die Wartezeit soll nur der User selbst sehen
    return i.followUp({ content: wait, flags: 64 });
  }
  
  const embed = new EmbedBuilder()
    .setColor(0xF1C40F)
    .setTitle("🎰 DAILY SPIN")
    .setDescription("**Drehe das Glücksrad!**\n\nKostenlos 1x pro Tag!\n\n🎁 **Belohnungen:**\n🟢 5 Coins (30%)\n🔵 10 Coins (25%)\n🟡 15 Coins (20%)\n🟠 25 Coins (15%)\n🟣 35 Coins (7%)\n🔴 50 Coins (3%)")
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({ text: "Viel Glück!" });
  
  const btn = new ButtonBuilder()
    .setCustomId("daily_spin:" + i.user.id)
    .setLabel("🎰 DREHEN!")
    .setStyle(ButtonStyle.Success);
  
  const row = new ActionRowBuilder().addComponents(btn);
  
  return i.reply({ embeds: [embed], components: [row] });
}

async function handleDailySpinButton(i) {
  const owner = i.customId.split(":")[1];
  if (owner && owner !== i.user.id) {
    return i.reply({ content: "❌ Das ist nicht dein Glücksrad. Starte dein eigenes mit `/betlabspin`!", flags: 64 });
  }
  await i.deferUpdate();
  if (spinning.has(i.user.id)) return;
  spinning.add(i.user.id);
  try {
  const wait = await waitText(i.user.id);
  if (wait) return await i.followUp({ content: wait, flags: 64 });
  const now = new Date();
  
  // Animation
  const anim1 = new EmbedBuilder()
    .setColor(0xF39C12)
    .setTitle("🎰 DAILY SPIN")
    .setDescription("# 🌀 DAS RAD DREHT SICH...\n\n⏳ Gleich weißt du es!")
    .setThumbnail(i.user.displayAvatarURL());
  
  await i.editReply({ embeds: [anim1], components: [] });
  await new Promise(r => setTimeout(r, 2000));
  
  // Belohnung ziehen
  const rand = Math.random() * 100;
  let cumulative = 0;
  let reward = SPIN_REWARDS[0];
  
  for (const r of SPIN_REWARDS) {
    cumulative += r.chance;
    if (rand <= cumulative) {
      reward = r;
      break;
    }
  }
  
  // Erst den Spin verbrauchen, dann auszahlen
  must(await supabase.from("daily_spin").upsert({ user_id: i.user.id, last_spin: now.toISOString() }), "daily_spin speichern");
  let res;
  try {
    res = await change(i.user.id, { coins: reward.coins });
  } catch (e) {
    await supabase.from("daily_spin").delete().eq("user_id", i.user.id); // nichts bekommen: darf nochmal drehen
    throw e;
  }
  const newCoins = res.after.coins;
  
  const resultEmbed = new EmbedBuilder()
    .setColor(0x57F287)
    .setTitle("🎊 GEWONNEN!")
    .setDescription(`# ${reward.emoji} +${reward.coins} COINS!\n\n✅ **Du hast ${reward.coins} Coins gewonnen!**\n\n💰 **Neue Balance:** ${newCoins} Coins\n\n⏰ **Nächster Spin:** In 24 Stunden!`)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({ text: "Komm morgen wieder! 🍀" });
  
  log(i.client, "SUCCESS", "Daily Spin", `User: ${i.user.tag}\nGewinn: ${reward.coins} Coins`, i.user);
  return await i.editReply({ embeds: [resultEmbed], components: [] });
  } finally { spinning.delete(i.user.id); }
}

module.exports = { betlabspin, handleDailySpinButton };
