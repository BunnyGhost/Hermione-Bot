// ============================================================
// 📦 DEPENDÊNCIAS EXTERNAS
// Importação das bibliotecas do Baileys, Terminal e Sistema
// ============================================================
const {
  makeWASocket,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  generateMessageIDV2,
  prepareWAMessageMedia,
  normalizeMessageContent
} = require("@whiskeysockets/baileys");

const qrcode = require("qrcode-terminal");
const path   = require("path");
const fs     = require("fs");
const P      = require("pino"); // Silencia os logs JSON verbosos do Baileys

// ============================================================
// ⚙️  MÓDULOS INTERNOS DO BOT
// Importação de comandos e configurações locais
// ============================================================
const { PREFIX }     = require("./config");
const BotMenu        = require("./commands/menu");
const handleSticker  = require("./commands/sticker");
const handleHidden   = require("./commands/hidden");
const handleWho      = require("./commands/who");
const handleAudio    = require("./commands/audio");
const handleHelp     = require("./commands/help");
const handleButtons  = require("./commands/buttonHandler"); // Captura cliques em botões
const { cttCommand } = require("./commands/ctt");
const handleDownload = require("./commands/downloader");    // 📥 /yt /pin /insta /tiktok (yt-dlp)
const handleWeather  = require("./commands/weather");       // 🌦️ /clima cidade UF

// Mapeia comando → plataforma (as chaves precisam bater com PLATFORMS no downloader.js)
const DOWNLOAD_CMDS = {
  yt    : "youtube",
  pin   : "pinterest",
  insta : "instagram",
  tiktok: "tiktok"
};

// ============================================================
// 🖼️  ASSETS — Caminhos centralizados das imagens
// Para trocar uma imagem, edite apenas aqui.
// ============================================================
const ASSETS = {
  menu     : path.join(__dirname, "assets", "menu2.jpg"),
  thumbnail: path.join(__dirname, "assets", "tumb.jpeg"),
  botImage : path.join(__dirname, "assets", "image.png")
};

// ============================================================
// 🎨  CORES DO TERMINAL (ANSI)
// Centralizadas aqui — para mudar uma cor, edite só esta linha.
// ============================================================
const C = {
  reset : "\x1b[0m",
  cyan  : "\x1b[36m",
  green : "\x1b[32m",
  yellow: "\x1b[33m",
  gray  : "\x1b[90m",
  white : "\x1b[37m",
  pink  : "\x1b[35m",
  blue  : "\x1b[34m",
  red   : "\x1b[31m"
};

// ============================================================
// ⏱️  ANTI-BAN
// Espaça as respostas (1 por segundo) para não parecer spam
// ============================================================
const RESPONSE_DELAY = 1000; // ms entre cada resposta
let nextSlot = 0;

// Agenda uma tarefa respeitando o intervalo mínimo entre as respostas
function scheduleResponse(task) {
  const now     = Date.now();
  const startAt = Math.max(now + RESPONSE_DELAY, nextSlot);
  nextSlot      = startAt + RESPONSE_DELAY;
  setTimeout(task, startAt - now);
}

// ============================================================
// 🖨️  LOGGER DO TERMINAL
// Todas as linhas do console usam o mesmo formato (printLog)
// ============================================================
const getTime   = () => new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const getName   = (msg, from) => (msg.pushName || from.split("@")[0].split(":")[0]).padEnd(16);
const getNumber = (from)      => from.split("@")[0].split(":")[0].padEnd(15);
const getOrigin = (from)      => from.endsWith("@g.us") ? "👥 Grupo  " : "👤 Privado";

// Linha padrão: [hora]  prefixo  nome  número  texto
const printLog = (prefix, name, number, text) => console.log(
  `${C.cyan}[${getTime()}]${C.reset}  ${prefix}  ${C.green}${name}${C.reset}  ${C.yellow}${number}${C.reset}  ${text}`
);

// Mensagem recebida
const logMessage = (from, content, message) =>
  printLog(getOrigin(from), getName(message, from), getNumber(from), `${C.gray}→${C.reset}  ${C.white}${content}${C.reset}`);

// Clique em botão
const logButton = (clickedId, from, message) =>
  printLog(`${C.pink}🖱️  Botão  ${C.reset}`, getName(message, from), getNumber(from), `${C.gray}→${C.reset}  ${C.white}${clickedId}${C.reset}`);

// Limpa o terminal e exibe o logo + cabeçalho da tabela de logs
function printHeader() {
  console.clear();
console.log(`
\x1b[38;5;198m██╗  ██╗███████╗██████╗ ███╗   ███╗██╗ ██████╗ ███╗   ██╗███████╗\x1b[0m
\x1b[38;5;199m██║  ██║██╔════╝██╔══██╗████╗ ████║██║██╔═══██╗████╗  ██║██╔════╝\x1b[0m
\x1b[38;5;200m███████║█████╗  ██████╔╝██╔████╔██║██║██║   ██║██╔██╗ ██║█████╗  \x1b[0m
\x1b[38;5;201m██╔══██║██╔══╝  ██╔══██╗██║╚██╔╝██║██║██║   ██║██║╚██╗██║██╔══╝  \x1b[0m
\x1b[38;5;207m██║  ██║███████╗██║  ██║██║ ╚═╝ ██║██║╚██████╔╝██║ ╚████║███████╗\x1b[0m
\x1b[38;5;218m╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝╚═╝ ╚═════╝ ╚═╝  ╚═══╝╚══════╝\x1b[0m
\x1b[38;5;213m⢸⣿⣿⣿⣿⠃⠄⢀⣴⡾⠃⠄⠄⠄⠄⠄⠈⠺⠟⠛⠛⠛⠛⠻⢿⣿⣿⣿⣿⣶⣤⡀⠄\x1b[0m
\x1b[38;5;213m⢸⣿⣿⣿⡟⢀⣴⣿⡿⠁⠄⠄⠄⠄⠄⠄⠄⠄⠄⠄⠄⠄⠄⠄⣸⣿⣿⣿⣿⣿⣿⣿⣷\x1b[0m
\x1b[38;5;213m⢸⣿⣿⠟⣴⣿⡿⡟⡼⢹⣷⢲⡶⣖⣾⣶⢄⠄⠄⠄⠄⠄⢀⣼⣿⢿⣿⣿⣿⣿⣿⣿⣿\x1b[0m
\x1b[38;5;213m⢸⣿⢫⣾⣿⡟⣾⡸⢠⡿⢳⡿⠍⣼⣿⢏⣿⣷⢄⡀⠄⢠⣾⢻⣿⣸⣿⣿⣿⣿⣿⣿⣿\x1b[0m
\x1b[38;5;213m⡿⣡⣿⣿⡟⡼⡁⠁⣰⠂⡾⠉⢨⣿⠃⣿⡿⠍⣾⣟⢤⣿⢇⣿⢇⣿⣿⢿⣿⣿⣿⣿⣿\x1b[0m
\x1b[38;5;213m⣱⣿⣿⡟⡐⣰⣧⡷⣿⣴⣧⣤⣼⣯⢸⡿⠁⣰⠟⢀⣼⠏⣲⠏⢸⣿⡟⣿⣿⣿⣿⣿⣿\x1b[0m
\x1b[38;5;213m⣿⣿⡟⠁⠄⠟⣁⠄⢡⣿⣿⣿⣿⣿⣿⣦⣼⢟⢀⡼⠃⡹⠃⡀⢸⡿⢸⣿⣿⣿⣿⣿⡟\x1b[0m
\x1b[38;5;213m⣿⣿⠃⠄⢀⣾⠋⠓⢰⣿⣿⣿⣿⣿⣿⠿⣿⣿⣾⣅⢔⣕⡇⡇⡼⢁⣿⣿⣿⣿⣿⣿⢣\x1b[0m
\x1b[38;5;213m⣿⡟⠄⠄⣾⣇⠷⣢⣿⣿⣿⣿⣿⣿⣿⣭⣀⡈⠙⢿⣿⣿⡇⡧⢁⣾⣿⣿⣿⣿⣿⢏⣾\x1b[0m
\x1b[38;5;213m⣿⡇⠄⣼⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠟⢻⠇⠄⠄⢿⣿⡇⢡⣾⣿⣿⣿⣿⣿⣏⣼⣿\x1b[0m
\x1b[38;5;213m⣿⣷⢰⣿⣿⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⢰⣧⣀⡄⢀⠘⡿⣰⣿⣿⣿⣿⣿⣿⠟⣼⣿⣿\x1b[0m
\x1b[38;5;213m⢹⣿⢸⣿⣿⠟⠻⢿⣿⣿⣿⣿⣿⣿⣿⣶⣭⣉⣤⣿⢈⣼⣿⣿⣿⣿⣿⣿⠏⣾⣹⣿⣿\x1b[0m  \x1b[38;5;198m╭────────────────────────────╮\x1b[0m
\x1b[38;5;213m⢸⠇⡜⣿⡟⠄⠄⠄⠈⠙⣿⣿⣿⣿⣿⣿⣿⣿⠟⣱⣻⣿⣿⣿⣿⣿⠟⠁⢳⠃⣿⣿⣿\x1b[0m  \x1b[38;5;198m│  🟢 CONECTADO COM SUCESSO! │\x1b[0m
\x1b[38;5;213m⠄⣰⡗⠹⣿⣄⠄⠄⠄⢀⣿⣿⣿⣿⣿⣿⠟⣅⣥⣿⣿⣿⣿⠿⠋⠄⠄⣾⡌⢠⣿⡿⠃\x1b[0m  \x1b[38;5;198m╰────────────────────────────╯\x1b[0m
\x1b[38;5;213m⠜⠋⢠⣷⢻⣿⣿⣶⣾⣿⣿⣿⣿⠿⣛⣥⣾⣿⠿⠟⠛⠉⠄⠄\x1b[0m
\x1b[35m                                  WhatsApp Bot by: Bunny Ghost         \x1b[0m`);

  console.log(`${C.blue}  🤖 Bot pronto para receber mensagens!${C.reset}\n`);
  const LINHA = "─".repeat(85);
  console.log(`${C.gray}  ${LINHA}`);
  console.log(`  ${"[Hora]".padEnd(10)}${"Origem".padEnd(12)}${"Nome".padEnd(18)}${"Telefone".padEnd(17)}${"→  Mensagem"}`);
  console.log(`  ${LINHA}${C.reset}\n`);
}

// ============================================================
// 🔓 UTILITÁRIO DE MENSAGENS
// ============================================================

// Abre as camadas que o WhatsApp põe em volta (temporária, visualização única, editada...)
const unwrapMessage = (m) => normalizeMessageContent(m) || m;

// ============================================================
// 🚨 DETECTOR DE MENSAGENS APAGADAS
// Lembra (só na memória) o texto das últimas mensagens e avisa
// no terminal quando alguém apaga uma delas
// ============================================================
const RECENT_MAX     = 1000;      // máximo de mensagens lembradas
const recentMessages = new Map(); // id da mensagem → { text, name, sender }
const deletedSeen    = new Set(); // ids já avisados (evita aviso duplicado)

// Rótulo de cada tipo de mídia (na ordem de prioridade)
const MEDIA_TAGS = {
  imageMessage   : "[🖼️ Imagem]",
  videoMessage   : "[🎥 Vídeo]",
  audioMessage   : "[🎵 Áudio]",
  stickerMessage : "[🧩 Sticker]",
  documentMessage: "[📄 Documento]",
  locationMessage: "[📍 Localização]",
  contactMessage : "[👤 Contato]"
};

// Texto legível da mensagem: o próprio texto, ou o tipo da mídia + legenda
function describeMessage(msgObj) {
  const inner = unwrapMessage(msgObj);

  const text = inner?.conversation || inner?.extendedTextMessage?.text;
  if (text) return text;

  const tag     = MEDIA_TAGS[Object.keys(MEDIA_TAGS).find((key) => inner?.[key])] || "";
  const caption = inner?.imageMessage?.caption || inner?.videoMessage?.caption || inner?.documentMessage?.caption || "";
  return `${tag} ${caption}`.trim();
}

// Mostra no terminal a mensagem apagada, com o conteúdo original (se o bot já a tinha visto)
function reportDeleted(from, originalId, revokeMsg) {
  if (!originalId || deletedSeen.has(originalId)) return;

  deletedSeen.add(originalId);
  if (deletedSeen.size > RECENT_MAX) deletedSeen.delete(deletedSeen.values().next().value);

  const cached  = recentMessages.get(originalId);
  const sender  = cached?.sender || revokeMsg?.key?.participant || from;
  const name    = (cached?.name || revokeMsg?.pushName || sender.split("@")[0].split(":")[0]).padEnd(16);
  const content = cached ? (cached.text || "[Mensagem sem texto]") : "[Conteúdo não encontrado]";

  printLog(`${getOrigin(from)}  ${C.red}🚨 [APAGADA]${C.reset}`, name, getNumber(sender), `${C.gray}→ Original: "${content}"${C.reset}`);
}

// Lembra o texto de cada mensagem e avisa quando chegar um "apagar para todos"
function trackDeleted(message) {
  if (!message?.message || message.key?.remoteJid === "status@broadcast") return;

  const from = message.key.remoteJid;
  const pm   = unwrapMessage(message.message)?.protocolMessage;

  // Mensagem de protocolo: se for "apagar para todos" (REVOKE), avisa
  if (pm) {
    if (pm.key && (pm.type === 0 || pm.type === "REVOKE" || pm.type == null)) reportDeleted(from, pm.key.id, message);
    return;
  }

  // Mensagem normal: guarda o texto (o item mais antigo sai quando passa do limite)
  const id = message.key.id;
  if (!id) return;

  recentMessages.delete(id);
  recentMessages.set(id, {
    text  : describeMessage(message.message),
    name  : message.key.fromMe ? "Você" : (message.pushName || ""),
    sender: message.key.participant || from
  });
  if (recentMessages.size > RECENT_MAX) recentMessages.delete(recentMessages.keys().next().value);
}

// ============================================================
// 🚀 sendMixedButtons — Estrutura de botões interativos
// Envia mensagem com imagem + botões (resposta rápida, lista, link)
// Se der erro, manda o mesmo conteúdo como texto simples
// ============================================================
const BIZ_NODE = {
  tag    : "biz",
  attrs  : {},
  content: [{
    tag    : "interactive",
    attrs  : { type: "native_flow", v: "1" },
    content: [{ tag: "native_flow", attrs: { name: "mixed", v: "9" } }]
  }]
};

const BOT_NODE = { tag: "bot", attrs: { biz_bot: "1" } };

async function sendMixedButtons(sock, jid, { title, text, footer, imagePath, buttons }) {
  try {
    // Botões simples { id, text } viram quick_reply; os demais passam direto
    const normalizedButtons = buttons.map((btn) =>
      btn.id && btn.text
        ? { name: "quick_reply", buttonParamsJson: JSON.stringify({ display_text: btn.text, id: btn.id }) }
        : btn
    );

    // Cabeçalho: com imagem (upload) ou só com título
    let header = { title: title || "", hasMediaAttachment: false };
    if (imagePath) {
      const { imageMessage } = await prepareWAMessageMedia(
        { image: fs.readFileSync(imagePath) },
        { upload: sock.waUploadToServer }
      );
      header = { hasMediaAttachment: true, imageMessage };
    }

    const msg = generateWAMessageFromContent(jid, {
      interactiveMessage: {
        header,
        body             : { text: text   || "" },
        footer           : { text: footer || "" },
        nativeFlowMessage: { buttons: normalizedButtons, messageParamsJson: "" }
      }
    }, {
      userJid  : sock.user?.id,
      messageId: generateMessageIDV2(sock.user?.id)
    });

    // Em grupo não envia o nó "bot" (só funciona no privado)
    const additionalNodes = jid.endsWith("@g.us") ? [BIZ_NODE] : [BIZ_NODE, BOT_NODE];
    await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes });

  } catch (err) {
    console.error(`${C.red}❌ Erro nos botões: ${err.message}${C.reset}`);
    await sock.sendMessage(jid, { text: `${title || ""}\n\n${text || ""}\n\n${footer || ""}`.trim() }).catch(() => {});
  }
}

// ============================================================
// 📋 HUB DE COMANDOS — IF/ELSE
// Cada comando = 1 if + 1 arquivo em ./commands
// ============================================================
async function runCommand(sock, message, from, content, command) {
  try {
    // ── /bot — Apresentação com imagem e menu de botões ────
    if (command === "bot") {
      await sendMixedButtons(sock, from, {
        title    : "\nHermione Bot",
        text     : "*₍₍⚞(˶>⩊<˶)⚟⁾⁾* \n_Nya~_ Hi bro! Tô aqui pra te ajudar!\nEscolha uma opção abaixo:",
        footer   : "By: Bunny Ghost",
        imagePath: ASSETS.botImage,
        buttons  : [
          { id: "teste", text: "Oi" },
          {
            name            : "single_select",
            buttonParamsJson: JSON.stringify({
              title   : "📋 Ver Comandos",
              sections: [{
                title: "⚙️ Menu de Comandos",
                rows : [
                  { id: "cmd_ping",    title: "🏓 Ping",    description: "Testar latência"       },
                  { id: "cmd_menu",    title: "📋 Menu",    description: "Ver todos os comandos" },
                  { id: "cmd_sticker", title: "🖼️ Sticker", description: "Criar figurinhas"      },
                  { id: "cmd_info",    title: "ℹ️ Info",    description: "Sobre o bot"           }
                ]
              }]
            })
          },
          {
            name            : "cta_url",
            buttonParamsJson: JSON.stringify({
              display_text: "🌐 GitHub",
              url         : "https://github.com/BunnyGhost",
              merchant_url: "https://github.com/BunnyGhost"
            })
          }
        ]
      });
      return;
    }

    // ── /yt /pin /insta /tiktok — Baixa vídeos via yt-dlp ──
    if (DOWNLOAD_CMDS[command]) {
      await handleDownload(sock, message, from, content, DOWNLOAD_CMDS[command]);
      return;
    }

    // ── /clima — Previsão do tempo (/clima cidade UF) ──────
    if (command === "clima") {
      await handleWeather(sock, message, from, content);
      return;
    }

    // ── /help — Ajuda sobre um comando ─────────────────────
    if (command === "help") {
      await handleHelp(sock, message, from, content);
      return;
    }

    // ── /au — Envia áudio ──────────────────────────────────
    if (command === "au") {
      await handleAudio(sock, from, message);
      return;
    }

    // ── /s — Faz figurinha normal ──────────────────────────
    if (command === "s") {
      await handleSticker(sock, message, from, content);
      return;
    }

    // ── /sa — Faz figurinha com áudio ──────────────────────
    if (command === "sa") {
      await handleSticker(sock, message, from, content, true);
      return;
    }

    // ── /hidden — Revela mídia de visualização única ───────
    if (command === "hidden") {
      await handleHidden(sock, message, from);
      return;
    }

    // ── /who — Informações do usuário ──────────────────────
    if (command === "who") {
      await handleWho(sock, message);
      return;
    }

    // ── /ctt — Envia a foto de perfil do mencionado ────────
    if (command === "ctt") {
      await cttCommand(sock, message, from, content);
      return;
    }

    // ── /menu — Menu visual principal (se a imagem falhar, manda só o texto) ──
    if (command === "menu") {
      try {
        await sock.sendMessage(from, {
          image      : { url: ASSETS.menu },
          caption    : BotMenu(),
          contextInfo: {
            externalAdReply: {
              title    : "By: Bunny Ghost",
              body     : "Ethical Hacker And Dev",
              mediaType: 1,
              thumbnail: fs.readFileSync(ASSETS.thumbnail)
            }
          }
        });
      } catch (err) {
        console.error(`${C.red}❌ Erro no menu: ${err.message}${C.reset}`);
        await sock.sendMessage(from, { text: BotMenu() }).catch(() => {});
      }
      return;
    }

    // ── /ping — Mede a velocidade de resposta ──────────────
    if (command === "ping") {
      const start = Date.now();
      await sock.sendMessage(from, { text: "🏓 Pong!" });
      await sock.sendMessage(from, { text: `⏱️ Latência: ${Date.now() - start}ms` });
      return;
    }

    // ── /infos — Carrega o comando de info externo ─────────
    if (command === "infos") {
      try {
        await require("./commands/info.js")(sock, from, PREFIX);
      } catch {
        await sock.sendMessage(from, { text: "❌ Erro ao carregar o módulo info.js" });
      }
      return;
    }

    // Comando desconhecido: ignora em silêncio

  } catch (err) {
    console.error(`${C.red}❌ Erro ao processar mensagem: ${err.message}${C.reset}`);
  }
}

// ============================================================
// 📨 PROCESSADOR DE MENSAGENS
// Fluxo linear: registro → botão → texto → comando
// ============================================================
function processMessage(sock, message) {
  // 1) Registra a mensagem (apagadas + cache de mídia do /hidden), mesmo que não seja comando
  trackDeleted(message);
  handleHidden.cacheMessage?.(message);

  if (!message.message) return;

  const from = message.key.remoteJid;
  if (from === "status@broadcast") return;
  if (unwrapMessage(message.message)?.protocolMessage) return; // aviso de apagar já tratado acima

  // 2) Clique em botão
  if (message.message.interactiveResponseMessage) {
    let clickedId = "";
    try {
      const raw = message.message.interactiveResponseMessage.nativeFlowResponseMessage?.paramsJson || "{}";
      clickedId = JSON.parse(raw).id || "";
    } catch (_) {}

    logButton(clickedId, from, message);
    scheduleResponse(async () => {
      try { await handleButtons(sock, message, clickedId); }
      catch (err) { console.error(`${C.red}❌ Erro no botão: ${err.message}${C.reset}`); }
    });
    return;
  }

  // 3) Texto da mensagem (conversa, resposta, legenda de imagem ou vídeo)
  const inner   = unwrapMessage(message.message);
  const content =
    inner?.conversation              ||
    inner?.extendedTextMessage?.text ||
    inner?.imageMessage?.caption     ||
    inner?.videoMessage?.caption     || "";

  logMessage(from, content, message);

  // 4) Comando (só mensagens que começam com o prefixo)
  if (!content.startsWith(PREFIX)) return;
  const command = content.slice(PREFIX.length).trim().split(/\s+/)[0].toLowerCase();
  if (!command) return;

  scheduleResponse(() => runCommand(sock, message, from, content, command));
}

// ============================================================
// 🔌 CONEXÃO PRINCIPAL COM O WHATSAPP
// Gerencia autenticação, QR Code, reconexão e eventos
// ============================================================
let reconnectTimer = null;

// Agenda a reconexão (garante que nunca existam duas ao mesmo tempo)
function scheduleReconnect(ms) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToWhatsApp();
  }, ms);
}

async function connectToWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState("auth_info_baileys");
    const { version }          = await fetchLatestBaileysVersion();

    console.clear();
    console.log(`${C.yellow}⏳ Estabelecendo conexão com os servidores...${C.reset}`);

    const sock = makeWASocket({
      version,
      auth   : state,
      logger : P({ level: "silent" }),
      // Identificação Android: usada para receber corretamente mídias de visualização única
      browser: Browsers.android ? Browsers.android("14") : Browsers.ubuntu("Chrome"),
      markOnlineOnConnect           : false,
      syncFullHistory               : false,
      generateHighQualityLinkPreview: true
    });

    // ── Estado da conexão (QR, aberta, fechada) ────────────
    sock.ev.on("connection.update", ({ connection, lastDisconnect, qr } = {}) => {
      if (qr) {
        console.clear();
        console.log("\n" + "=".repeat(50));
        console.log("📱 ESCANEIE O QR CODE PARA CONECTAR O BOT:");
        console.log("=".repeat(50));
        qrcode.generate(qr, { small: true });
      }

      if (connection === "open") printHeader();

      if (connection === "close") {
        // Deslogado pelo celular: apaga a sessão para gerar um novo QR
        if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
          fs.rmSync("auth_info_baileys", { recursive: true, force: true });
        }
        console.log(`${C.red}🔴 Conexão encerrada. Reconectando em 3s...${C.reset}`);
        scheduleReconnect(3000);
      }
    });

    // ── Salva as credenciais sempre que mudarem ────────────
    sock.ev.on("creds.update", saveCreds);

    // ── Mensagens apagadas (segunda fonte do aviso) ────────
    // messageStubType 1 = REVOKE
    sock.ev.on("messages.update", (updates) => {
      for (const { key, update } of updates || []) {
        if (update?.messageStubType === 1) reportDeleted(key.remoteJid, key.id, null);
      }
    });

    // ── Mensagens recebidas (todas as do lote) ─────────────
    sock.ev.on("messages.upsert", ({ messages } = {}) => {
      for (const message of messages || []) {
        try { processMessage(sock, message); }
        catch (err) { console.error(`${C.red}❌ Erro ao ler mensagem: ${err.message}${C.reset}`); }
      }
    });

  } catch (error) {
    console.error(`${C.red}❌ Falha na conexão: ${error.message}${C.reset}`);
    scheduleReconnect(5000);
  }
}

connectToWhatsApp();
