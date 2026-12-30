const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require("discord.js");

const { log } = require("./logger");

const TEAM_ROLE_ID = "963870711678640188";
const DEFAULT_IMAGE = "https://s1.directupload.eu/images/260424/twd9ydz3.jpg";
const DEFAULT_COLOR = 0xE67E22;

const sessions = new Map();

function isTeam(i) {
  return i.member && i.member.roles && i.member.roles.cache.has(TEAM_ROLE_ID);
}

function hexToInt(hex) {
  if (!hex) return DEFAULT_COLOR;
  const clean = hex.replace("#", "");
  const parsed = parseInt(clean, 16);
  return isNaN(parsed) ? DEFAULT_COLOR : parsed;
}

function buildPreviewEmbed(session) {
  return new EmbedBuilder()
    .setColor(session.color || DEFAULT_COLOR)
    .setTitle(session.title || "(Kein Titel)")
    .setDescription(session.description || "(Kein Text)")
    .setImage(session.image || DEFAULT_IMAGE);
}

function buildPreviewButtons(sessionId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("eb_edit_" + sessionId)
      .setLabel("✏️ Bearbeiten")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("eb_send_" + sessionId)
      .setLabel("✅ Senden")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("eb_cancel_" + sessionId)
      .setLabel("❌ Abbrechen")
      .setStyle(ButtonStyle.Danger)
  );
}

async function startEmbedBuilder(i) {
  if (!isTeam(i)) {
    log(i.client, "WARN", "Unberechtigter Zugriff",
      "User: " + i.user.tag + " versuchte /betlabsend ohne Team-Rolle",
      i.user
    );
    return i.reply({ content: "Keine Berechtigung.", flags: 64 });
  }

  const sessionId = i.user.id + "_" + Date.now();

  sessions.set(sessionId, {
    channelId: null,
    title: "",
    description: "",
    image: DEFAULT_IMAGE,
    color: DEFAULT_COLOR
  });

  const modal = new ModalBuilder()
    .setCustomId("eb_modal_" + sessionId)
    .setTitle("Embed Builder");

  const channelInput = new TextInputBuilder()
    .setCustomId("eb_channel")
    .setLabel("Channel-ID")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("z.B. 1234567890123456789")
    .setRequired(true)
    .setMaxLength(25);

  const titleInput = new TextInputBuilder()
    .setCustomId("eb_title")
    .setLabel("Titel")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("Titel des Embeds")
    .setRequired(true)
    .setMaxLength(256);

  const descInput = new TextInputBuilder()
    .setCustomId("eb_desc")
    .setLabel("Text / Beschreibung")
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder("Dein Text hier...")
    .setRequired(true)
    .setMaxLength(4000);

  const imageInput = new TextInputBuilder()
    .setCustomId("eb_image")
    .setLabel("Bild URL (leer = Standard)")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("https://...")
    .setRequired(false)
    .setMaxLength(500);

  const colorInput = new TextInputBuilder()
    .setCustomId("eb_color")
    .setLabel("Farbe Hex (leer = #E67E22)")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("#E67E22")
    .setRequired(false)
    .setMaxLength(7);

  modal.addComponents(
    new ActionRowBuilder().addComponents(channelInput),
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(descInput),
    new ActionRowBuilder().addComponents(imageInput),
    new ActionRowBuilder().addComponents(colorInput)
  );

  await i.showModal(modal);
}

async function handleModal(i, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return i.reply({ content: "Session abgelaufen. Bitte /betlabsend nochmal verwenden.", flags: 64 });

  const channelId = i.fields.getTextInputValue("eb_channel").trim();
  const title     = i.fields.getTextInputValue("eb_title");
  const desc      = i.fields.getTextInputValue("eb_desc");
  const image     = i.fields.getTextInputValue("eb_image");
  const color     = i.fields.getTextInputValue("eb_color");

  const channel = i.guild.channels.cache.get(channelId) ||
    await i.guild.channels.fetch(channelId).catch(function() { return null; });

  if (!channel || !channel.isTextBased()) {
    return i.reply({
      content: "❌ Channel-ID nicht gefunden: `" + channelId + "`\nBitte prüfe die ID und versuche es erneut mit /betlabsend.",
      flags: 64
    });
  }

  session.channelId   = channelId;
  session.title       = title;
  session.description = desc;
  session.image       = image && image.startsWith("http") ? image : DEFAULT_IMAGE;
  session.color       = color ? hexToInt(color) : DEFAULT_COLOR;

  await i.reply({
    content: "**Vorschau** → Ziel: <#" + channelId + ">",
    embeds: [buildPreviewEmbed(session)],
    components: [buildPreviewButtons(sessionId)],
    flags: 64
  });
}

async function openEditModal(i, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return i.reply({ content: "Session abgelaufen.", flags: 64 });

  const modal = new ModalBuilder()
    .setCustomId("eb_modal_" + sessionId)
    .setTitle("Embed bearbeiten");

  const channelInput = new TextInputBuilder()
    .setCustomId("eb_channel")
    .setLabel("Channel-ID")
    .setStyle(TextInputStyle.Short)
    .setValue(session.channelId || "")
    .setRequired(true)
    .setMaxLength(25);

  const titleInput = new TextInputBuilder()
    .setCustomId("eb_title")
    .setLabel("Titel")
    .setStyle(TextInputStyle.Short)
    .setValue(session.title || "")
    .setRequired(true)
    .setMaxLength(256);

  const descInput = new TextInputBuilder()
    .setCustomId("eb_desc")
    .setLabel("Text / Beschreibung")
    .setStyle(TextInputStyle.Paragraph)
    .setValue(session.description || "")
    .setRequired(true)
    .setMaxLength(4000);

  const imageInput = new TextInputBuilder()
    .setCustomId("eb_image")
    .setLabel("Bild URL (leer = Standard)")
    .setStyle(TextInputStyle.Short)
    .setValue(session.image === DEFAULT_IMAGE ? "" : (session.image || ""))
    .setRequired(false)
    .setMaxLength(500);

  const colorInput = new TextInputBuilder()
    .setCustomId("eb_color")
    .setLabel("Farbe Hex (leer = #E67E22)")
    .setStyle(TextInputStyle.Short)
    .setValue(session.color === DEFAULT_COLOR ? "" : "#" + session.color.toString(16).padStart(6, "0"))
    .setRequired(false)
    .setMaxLength(7);

  modal.addComponents(
    new ActionRowBuilder().addComponents(channelInput),
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(descInput),
    new ActionRowBuilder().addComponents(imageInput),
    new ActionRowBuilder().addComponents(colorInput)
  );

  await i.showModal(modal);
}

async function handleSend(i, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return i.reply({ content: "Session abgelaufen.", flags: 64 });

  const channel = i.guild.channels.cache.get(session.channelId) ||
    await i.guild.channels.fetch(session.channelId).catch(function() { return null; });

  if (!channel) return i.reply({ content: "Channel nicht gefunden.", flags: 64 });

  sessions.delete(sessionId); // ab hier kann ein zweiter Klick nichts mehr senden
  await i.deferUpdate();
  try {
    await channel.send({ embeds: [buildPreviewEmbed(session)] });
  } catch (e) {
    sessions.set(sessionId, session);
    return i.followUp({ content: "❌ Konnte nicht gesendet werden: " + e.message + "\nPrüfe, ob der Bot dort schreiben darf und ob der Bild-Link stimmt.", flags: 64 });
  }

  // LOGGING HINZUGEFÜGT
  log(i.client, "EMBED", "Embed gesendet",
    "Titel: " + session.title + "\n" +
    "Channel: #" + channel.name + " (" + channel.id + ")\n" +
    "Beschreibung (first 100): " + session.description.substring(0, 100),
    i.user
  );

  await i.editReply({
    content: "",
    embeds: [
      new EmbedBuilder()
        .setColor(0x57F287)
        .setTitle("✅ Gesendet!")
        .setDescription("Der Embed wurde in <#" + channel.id + "> gesendet.")
    ],
    components: []
  });
}

async function handleCancel(i, sessionId) {
  sessions.delete(sessionId);
  await i.update({
    content: "",
    embeds: [
      new EmbedBuilder()
        .setColor(0xED4245)
        .setTitle("❌ Abgebrochen")
        .setDescription("Der Embed Builder wurde abgebrochen.")
    ],
    components: []
  });
}

async function handleEmbedBuilder(i) {
  if (i.isButton()) {
    if (i.customId.startsWith("eb_edit_")) {
      const sessionId = i.customId.replace("eb_edit_", "");
      return openEditModal(i, sessionId);
    }
    if (i.customId.startsWith("eb_send_")) {
      const sessionId = i.customId.replace("eb_send_", "");
      return handleSend(i, sessionId);
    }
    if (i.customId.startsWith("eb_cancel_")) {
      const sessionId = i.customId.replace("eb_cancel_", "");
      return handleCancel(i, sessionId);
    }
  }

  if (i.isModalSubmit() && i.customId.startsWith("eb_modal_")) {
    const sessionId = i.customId.replace("eb_modal_", "");
    return handleModal(i, sessionId);
  }

  return false;
}

module.exports = { startEmbedBuilder, handleEmbedBuilder };
