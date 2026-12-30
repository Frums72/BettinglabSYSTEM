process.env.TZ = "Europe/Berlin"; // alle Uhrzeiten in deutscher Zeit

const {
  Client,
  GatewayIntentBits,
  Partials,
  SlashCommandBuilder,
  REST,
  Routes,
  InteractionContextType
} = require("discord.js");

const { cacheInvites, handleInviteCreate, selfTest: inviteSelfTest, handleJoin, handleLeave, handleCommand: handleInviteCommand } = require("./invites");
const { handleInteraction: handleTicketInteraction, restoreTickets } = require("./tickets");
const { log } = require("./logger");
const { sendWelcome } = require("./welcome");
const { updateStats } = require("./stats");
const { startEmbedBuilder, handleEmbedBuilder } = require("./embedbuilder");
const { handleMessage: handleAutomod } = require("./automod");
const { handleMessage: handleLevelMessage, handleReaction, handleCommand: handleLevelCommand, handleBlackjackButton, handleHighLowButton, handleRaceButton } = require("./levels");
const { handleDailySpinButton } = require("./dailyspin");
const { handleGiveawayDraw, initGiveaways, BTN_PREFIX } = require("./giveaway");
const { startReminderSystem, handleReminderButton } = require("./reminders");
const { startLeaderboardSystem } = require("./leaderboard");
const { handleModerationCommands: handleModCommand } = require("./moderation");
const { startServerLog } = require("./serverlog");
const { autoDailyReward } = require("./dailyrewards");
const { handleProofCommand, sendProofInfoMessage } = require("./proof");

const TOKEN     = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,   // wer hat gebannt/Rollen geändert (Audit-Log)
    GatewayIntentBits.GuildVoiceStates,  // Sprachkanäle
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent
  ],
  // Damit auch Reaktionen auf ältere Nachrichten (vor dem Bot-Start) ankommen
  partials: [Partials.Message, Partials.Reaction, Partials.User]
});

startServerLog(client); // schreibt alles mit, was auf dem Server passiert

const commands = [
  // Help & Info
  new SlashCommandBuilder().setName("help").setDescription("Alle Commands anzeigen"),
  new SlashCommandBuilder().setName("teamhelp").setDescription("Team Commands (Team Only)"),
  new SlashCommandBuilder().setName("betlabhelp").setDescription("Alle Commands anzeigen"),
  
  // Embed Builder
  new SlashCommandBuilder().setName("betlabsend").setDescription("Embed Builder"),
  new SlashCommandBuilder().setName("betlabsendticketpanel").setDescription("Ticket Panel senden"),
  
  // Invites
  new SlashCommandBuilder()
    .setName("betlabinvites")
    .setDescription("Invite-Stats anzeigen")
    .addUserOption(o => o.setName("user").setDescription("User (optional)")),
  new SlashCommandBuilder()
    .setName("betlabinvitesedit")
    .setDescription("Invites manuell setzen")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addStringOption(o => o.setName("type").setDescription("Typ").setRequired(true)
      .addChoices({ name: "Normal", value: "normal" }, { name: "Betlab", value: "betlab" }))
    .addIntegerOption(o => o.setName("amount").setDescription("Anzahl").setRequired(true).setMinValue(0)),
  new SlashCommandBuilder()
    .setName("betlabinviteclear")
    .setDescription("Invites zurücksetzen")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true)),
  new SlashCommandBuilder()
    .setName("betlabsendbetlab")
    .setDescription("Betlab-Invites vergeben")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addIntegerOption(o => o.setName("amount").setDescription("Anzahl (minus zum Abziehen)").setRequired(true)),
  
  // Moderation
  new SlashCommandBuilder()
    .setName("betlabban")
    .setDescription("User bannen")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addStringOption(o => o.setName("grund").setDescription("Grund"))
    .addIntegerOption(o => o.setName("tage").setDescription("Nachrichten löschen (0-7 Tage)").setMinValue(0).setMaxValue(7)),
  new SlashCommandBuilder()
    .setName("betlabtimeout")
    .setDescription("User timeouten")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addIntegerOption(o => o.setName("minuten").setDescription("Dauer in Minuten").setRequired(true).setMinValue(1).setMaxValue(40320))
    .addStringOption(o => o.setName("grund").setDescription("Grund")),
  new SlashCommandBuilder()
    .setName("betlabuntimeout")
    .setDescription("Timeout aufheben")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addStringOption(o => o.setName("grund").setDescription("Grund")),
  new SlashCommandBuilder()
    .setName("betlabwarn")
    .setDescription("User verwarnen (per DM)")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addStringOption(o => o.setName("grund").setDescription("Grund").setRequired(true)),
  new SlashCommandBuilder()
    .setName("betlabkick")
    .setDescription("User kicken")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addStringOption(o => o.setName("grund").setDescription("Grund")),
  new SlashCommandBuilder()
    .setName("betlabunban")
    .setDescription("User entbannen")
    .addStringOption(o => o.setName("userid").setDescription("User ID").setRequired(true))
    .addStringOption(o => o.setName("grund").setDescription("Grund")),
  new SlashCommandBuilder()
    .setName("betlabclearchat")
    .setDescription("Nachrichten löschen")
    .addIntegerOption(o => o.setName("anzahl").setDescription("Anzahl (1-100)").setRequired(true).setMinValue(1).setMaxValue(100)),
  
  // Level & Coins System
  new SlashCommandBuilder()
    .setName("betlabcoins")
    .setDescription("Coins & Level anzeigen")
    .addUserOption(o => o.setName("user").setDescription("User (optional)")),
  new SlashCommandBuilder()
    .setName("betlabxp")
    .setDescription("XP & Level Stats anzeigen")
    .addUserOption(o => o.setName("user").setDescription("User (optional)")),
  new SlashCommandBuilder()
    .setName("betlabcoinflip")
    .setDescription("Coinflip - Glücksspiel!")
    .addIntegerOption(o => o.setName("anzahl").setDescription("Wie viele Coins setzen?").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName("betlabdice")
    .setDescription("Dice - Rate die Zahl! (1-6)")
    .addIntegerOption(o => o.setName("anzahl").setDescription("Wie viele Coins setzen?").setRequired(true).setMinValue(1))
    .addIntegerOption(o => o.setName("zahl").setDescription("Welche Zahl? (1-6)").setRequired(true).setMinValue(1).setMaxValue(6)),
  new SlashCommandBuilder()
    .setName("betlabblackjack")
    .setDescription("Blackjack - Komm näher an 21!")
    .addIntegerOption(o => o.setName("anzahl").setDescription("Wie viele Coins setzen?").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName("betlabhighlow")
    .setDescription("High/Low - Rate höher oder niedriger!")
    .addIntegerOption(o => o.setName("anzahl").setDescription("Wie viele Coins setzen?").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName("betlabrace")
    .setDescription("Race - 10 Tiere rennen!")
    .addIntegerOption(o => o.setName("anzahl").setDescription("Wie viele Coins setzen?").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName("betlabspin")
    .setDescription("Daily Spin - 1x pro Tag kostenlos!"),
  new SlashCommandBuilder()
    .setName("giveaway")
    .setDescription("Starte ein Giveaway!")
    .addStringOption(o => o.setName("gewinn").setDescription("Was gibt es zu gewinnen? (z.B. '500' oder '500 Coins' für Coins, sonst Text)").setRequired(true))
    .addIntegerOption(o => o.setName("dauer").setDescription("Dauer in Minuten (Standard: 60, 1440 = 1 Tag)").setMinValue(1).setMaxValue(86400))
    .addRoleOption(o => o.setName("rolle").setDescription("Nur User mit dieser Rolle dürfen teilnehmen"))
    .addIntegerOption(o => o.setName("mindest_level").setDescription("Mindest-Level zum Teilnehmen").setMinValue(1))
    .addChannelOption(o => o.setName("channel").setDescription("Anderer Channel? (Standard: der aktuelle)")),
  new SlashCommandBuilder()
    .setName("erinnerung")
    .setDescription("Tägliche Erinnerungs-DM an- oder ausschalten")
    .addStringOption(o => o.setName("modus").setDescription("An oder aus?").setRequired(true).addChoices(
      { name: "🔔 An", value: "an" },
      { name: "🔕 Aus", value: "aus" }
    )),
  new SlashCommandBuilder()
    .setName("betlabeditcoins")
    .setDescription("Coins manuell setzen (Team Only)")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addIntegerOption(o => o.setName("anzahl").setDescription("Anzahl").setRequired(true).setMinValue(0)),
  new SlashCommandBuilder()
    .setName("betlabeditxp")
    .setDescription("XP manuell setzen (Team Only)")
    .addUserOption(o => o.setName("user").setDescription("User").setRequired(true))
    .addIntegerOption(o => o.setName("xp").setDescription("Total XP Anzahl").setRequired(true).setMinValue(0)),
  new SlashCommandBuilder()
    .setName("betlabstats")
    .setDescription("Deine komplette Statistik!"),
  new SlashCommandBuilder()
    .setName("betlabranking")
    .setDescription("TOP 5 Rankings")
    .addStringOption(o => o.setName("type").setDescription("Typ").setRequired(true)
      .addChoices(
        { name: "Invites", value: "invites" },
        { name: "Coins", value: "coins" },
        { name: "XP/Level", value: "xp" }
      )),
  new SlashCommandBuilder()
    .setName("betlabproof")
    .setDescription("Poste einen Proof deiner Gewinne!")
    .addStringOption(o => o.setName("text").setDescription("Dein Proof Text").setRequired(true).setMaxLength(1500))
    .addAttachmentOption(o => o.setName("bild").setDescription("Screenshot (optional)"))
  
].map(c => {
  // Nur /help und /erinnerung gehen auch per DM, alles andere braucht den Server
  if (!["help", "erinnerung"].includes(c.name)) c.setContexts(InteractionContextType.Guild);
  return c.toJSON();
});

const rest = new REST({ version: "10" }).setToken(TOKEN);
(async function() {
  try {
    console.log("Registriere Commands...");
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
    console.log("✅ " + commands.length + " Commands registriert!");
  } catch (e) { 
    console.error("❌ Commands fehlgeschlagen:", e); 
  }
})();

client.once("clientReady", async function() {
  console.log("🚀 Online als " + client.user.tag);
  
  for (const guild of client.guilds.cache.values()) {
    try { await cacheInvites(guild); } catch (e) { console.error("cacheInvites Fehler:", e.message); }
    try { await updateStats(guild, client); } catch (e) { console.error("updateStats Fehler:", e.message); }
    try { await restoreTickets(guild, client); } catch (e) { console.error("restoreTickets Fehler:", e.message); }
  }
  
  inviteSelfTest();
  
  log(client, "SUCCESS", "Bot gestartet", "Tag: " + client.user.tag);
  
  // Reminder System starten
  startReminderSystem(client);
  
  // Weekly Rewards + Jackpot (ohne Channel-Nachricht)
  startLeaderboardSystem(client);

  // Laufende Giveaways wiederfinden
  initGiveaways(client);
  
  // Proof Info Message senden
  sendProofInfoMessage(client);
});

// Jeder Schritt läuft für sich: ein Fehler (z.B. bei der Begrüßung) hält die anderen nicht auf
async function step(name, fn) {
  try { return await fn(); } catch (e) {
    console.error("❌ " + name + " Fehler:", e);
    log(client, "ERROR", name + " Fehler", e && e.message ? e.message : String(e));
  }
}

client.on("guildCreate", async function(guild) {
  await step("Einladungen", () => cacheInvites(guild));
  await step("Stats", () => updateStats(guild, client));
  log(client, "INFO", "Neuer Server beigetreten", "Guild: " + guild.name + " (" + guild.id + ")");
});

client.on("inviteCreate", handleInviteCreate);

client.on("guildMemberAdd", function(member) {
  step("Invite-Zählung", () => handleJoin(member, client)); // sofort, damit der richtige Link erkannt wird
  step("Willkommen", () => sendWelcome(member, client));
  step("Stats", () => updateStats(member.guild, client));
});

client.on("guildMemberRemove", function(member) {
  step("Invite-Abzug", () => handleLeave(member, client));
  step("Stats", () => updateStats(member.guild, client));
});

client.on("guildMemberUpdate", function(oldMember, newMember) {
  step("Stats", () => updateStats(newMember.guild, client));
});

// Nachrichten: Automod + Level System
client.on("messageCreate", async function(message) {
  if (await step("Automod", () => handleAutomod(message, client))) return; // gelöscht: keine XP
  await step("Daily Reward", () => autoDailyReward(message));
  await step("XP", () => handleLevelMessage(message, client));
});

// Links nachträglich hineinbearbeiten geht auch nicht
client.on("messageUpdate", function(oldMessage, message) {
  if (message.partial || oldMessage.content === message.content) return;
  if (Date.now() - message.createdTimestamp > 24 * 3600000) return; // alte Nachrichten in Ruhe lassen
  step("Automod", () => handleAutomod(message, client, true));
});

// Discord wartet nur 3 Sekunden. Darum bekommt jeder Befehl sofort ein "denkt nach...",
// und i.reply() füllt danach diese Antwort. So geht nichts mehr doppelt oder ins Leere.
async function answerFirst(i, isPublic) {
  await i.deferReply(isPublic ? {} : { flags: 64 });
  i.deferReply = async function() {};
  i.reply = function(opts) {
    if (typeof opts === "string") return i.editReply(opts);
    const o = Object.assign({}, opts);
    delete o.flags;
    return i.editReply(o);
  };
}

client.on("interactionCreate", async function(i) {
  try {
    // Erinnerungs-Buttons (kommen aus DMs)
    if (i.isButton() && (i.customId === "reminder_off" || i.customId === "reminder_on")) {
      await handleReminderButton(i);
      return;
    }

    if (i.isChatInputCommand()) {
      // Embed Builder
      if (i.commandName === "betlabsend") return await startEmbedBuilder(i);
      
      await answerFirst(i, i.commandName === "betlabspin");
      
      // Proof Command
      if (i.commandName === "betlabproof") return await handleProofCommand(i);
      
      // Invite Commands
      const inviteHandled = await handleInviteCommand(i, client);
      if (inviteHandled) return;
      
      // Level Commands
      const levelHandled = await handleLevelCommand(i, client);
      if (levelHandled) return;
      
      // Moderation Commands
      const modHandled = await handleModCommand(i);
      if (modHandled) return;
      return i.reply("❌ Diesen Befehl gibt es nicht mehr.");
    }
    
    // Embed Builder Interactions
    const ebHandled = await handleEmbedBuilder(i);
    if (ebHandled !== false) return;
    
    // Blackjack Buttons
    if (i.customId && (i.customId === "bj_hit" || i.customId === "bj_stand" || i.customId === "bj_double" || i.customId === "bj_surrender")) {
      await handleBlackjackButton(i, client);
      return;
    }
    
    // High/Low Buttons
    if (i.customId && (i.customId === "hl_higher" || i.customId === "hl_lower" || i.customId === "hl_cashout")) {
      await handleHighLowButton(i, client);
      return;
    }
    
    // Race Buttons
    if (i.customId && i.customId.startsWith("race_")) {
      await handleRaceButton(i, client);
      return;
    }
    
    // Daily Spin Button
    if (i.customId && i.customId.split(":")[0] === "daily_spin") {
      await handleDailySpinButton(i);
      return;
    }
    
    // Giveaway Draw Button
    if (i.customId && i.customId.startsWith(BTN_PREFIX)) {
      await handleGiveawayDraw(i);
      return;
    }
    
    // Ticket Interactions
    await handleTicketInteraction(i, client);
  } catch (e) {
    console.error("Interaction Fehler:", e);
    log(client, "ERROR", "Interaction Fehler", (i.commandName ? "/" + i.commandName : i.customId || "?") + "\n" + (e && e.message ? e.message : String(e)), i.user);
    // Der User soll nicht ohne Antwort dastehen
    const text = { content: "❌ Da ist etwas schiefgelaufen. Bitte versuch es gleich nochmal.", embeds: [], components: [] };
    if (i.isRepliable && i.isRepliable()) {
      if (i.isChatInputCommand() && i.deferred) await i.editReply(text).catch(() => {});
      else if (i.deferred || i.replied) await i.followUp({ content: text.content, flags: 64 }).catch(() => {});
      else await i.reply({ content: text.content, flags: 64 }).catch(() => {});
    }
  }
});

// Reaction Listener
client.on("messageReactionAdd", async function(reaction, user) {
  try {
    if (user.partial) await user.fetch();
    await handleReaction(reaction, user, client);
  } catch(e) {
    console.error("Reaction Fehler:", e);
    log(client, "ERROR", "Reaktion Fehler", e && e.message ? e.message : String(e));
  }
});

client.login(TOKEN);
