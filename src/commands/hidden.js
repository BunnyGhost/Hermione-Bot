// commands/hidden.js - COMANDO PARA REVELAR MÍDIA DE VISUALIZAÇÃO ÚNICA
"use strict";

const {
  downloadContentFromMessage,
  downloadMediaMessage,
  normalizeMessageContent
} = require("@whiskeysockets/baileys");
const P = require("pino");

// ─── Configurações ───────────────────────────────────────────────────────────
const logger    = P({ level: "silent" });
const CACHE_MAX = 1000;                    // máximo de mídias guardadas na memória
const CACHE_TTL = 30 * 24 * 60 * 60 * 1000; // 30 dias
const mediaCache = new Map();              // "chat:id" → { message, cachedAt }

// Tipos de mídia suportados: [campo da mensagem, tipo para o download]
const MEDIA_TYPES = [
  ["imageMessage",    "image"],
  ["videoMessage",    "video"],
  ["audioMessage",    "audio"],
  ["documentMessage", "document"]
];

const cacheKey = (jid, id) => `${jid}:${id}`;

// ─── Utilitários ─────────────────────────────────────────────────────────────

// Abre as camadas que o WhatsApp põe em volta (visualização única V1/V2/Extension, temporária, editada...)
const unwrap = (m) => normalizeMessageContent(m) || m;

// Identifica a mídia da mensagem → { media, type } (ou null se não tiver mídia)
function getMediaInfo(message) {
  const content = unwrap(message?.message || message);

  for (const [key, type] of MEDIA_TYPES) {
    if (content?.[key] && typeof content[key] === "object") return { media: content[key], type };
  }
  return null;
}

// Guarda na memória toda mídia recebida (o index.js chama isso a cada mensagem)
function cacheMessage(message) {
  const jid = message?.key?.remoteJid;
  const id  = message?.key?.id;

  if (!message?.message || !jid || !id || jid === "status@broadcast") return;
  if (!getMediaInfo(message)) return; // só mídias interessam

  const key = cacheKey(jid, id);

  // Apaga antes de inserir: o item volta para o fim da fila (mais recente)
  mediaCache.delete(key);
  mediaCache.set(key, { message, cachedAt: Date.now() });

  // Passou do limite? Remove o mais antigo
  if (mediaCache.size > CACHE_MAX) mediaCache.delete(mediaCache.keys().next().value);
}

// Acha o contexto da citação (reply) em qualquer tipo de mensagem
function getQuotedContext(message) {
  const content = unwrap(message?.message || message);

  for (const value of Object.values(content || {})) {
    if (value?.contextInfo?.stanzaId) return value.contextInfo;
  }
  return null;
}

// A mídia só pode ser baixada se tiver chave (não vazia) e url ou directPath
const hasDownloadData = (media) => media?.mediaKey?.length > 0 && Boolean(media.url || media.directPath);

// ─── Download ────────────────────────────────────────────────────────────────

async function downloadMedia(sock, originalMessage, { media, type }) {
  if (!hasDownloadData(media)) {
    const err = new Error("A mídia não possui os dados necessários para download.");
    err.noData = true; // o handler usa isso para dar uma resposta mais clara
    throw err;
  }

  // 1ª tentativa: download pela mensagem completa (aceita pedir reenvio ao celular se expirou)
  try {
    const buffer = await downloadMediaMessage(
      { ...originalMessage, message: unwrap(originalMessage.message) },
      "buffer",
      {},
      { logger, reuploadRequest: (msg) => sock.updateMediaMessage(msg) }
    );
    if (buffer?.length) return Buffer.from(buffer);
  } catch (error) {
    console.warn(`[HIDDEN] Download principal falhou: ${error.message}`);
  }

  // 2ª tentativa: download direto pela estrutura da mídia
  const chunks = [];
  for await (const chunk of await downloadContentFromMessage(media, type)) chunks.push(Buffer.from(chunk));

  const buffer = Buffer.concat(chunks);
  if (!buffer.length) throw new Error("O download retornou uma mídia vazia.");
  return buffer;
}

// ─── Envio ───────────────────────────────────────────────────────────────────

// Envia a mídia revelada como mídia NORMAL
async function sendMedia(sock, from, message, buffer, { media, type }) {
  // Vídeo
  if (type === "video") {
    await sock.sendMessage(from, {
      video  : buffer,
      caption: "🎥 *VÍDEO REVELADO*\n\nNada fica oculto para Bunny 🕶️"
    }, { quoted: message });
  }

  // Imagem
  else if (type === "image") {
    await sock.sendMessage(from, {
      image  : buffer,
      caption: "📸 *IMAGEM REVELADA*\n\nNada fica oculto para Bunny 🕶️"
    }, { quoted: message });
  }

  // Áudio: enviado como mensagem de voz
  else if (type === "audio") {
    await sock.sendMessage(from, { audio: buffer, mimetype: "audio/mp4", ptt: true }, { quoted: message });
  }

  // Documento
  else if (type === "document") {
    await sock.sendMessage(from, {
      document: buffer,
      mimetype: media.mimetype || "application/octet-stream",
      fileName: media.fileName || "arquivo",
      caption : media.caption  || ""
    }, { quoted: message });
  }

  else throw new Error("Tipo de mídia não suportado.");
}

// ─── Handler Principal ───────────────────────────────────────────────────────

async function handleHidden(sock, message, from) {
  try {
    // 1. Precisa ser uma resposta (reply) a uma mídia
    const context = getQuotedContext(message);

    if (!context?.stanzaId) {
      await sock.sendMessage(from, {
        text: "⚠️ Responda diretamente à foto, vídeo ou áudio de visualização única com /hidden."
      }, { quoted: message });
      return true;
    }

    // 2. Procura a mensagem original no cache (ignora itens vencidos)
    const cached = mediaCache.get(cacheKey(from, context.stanzaId));
    let originalMessage = cached && Date.now() - cached.cachedAt <= CACHE_TTL ? cached.message : null;

    // 3. Sem cache: tenta usar a mídia que veio dentro da própria citação
    if (!originalMessage && context.quotedMessage) {
      originalMessage = {
        key    : { remoteJid: from, id: context.stanzaId, participant: context.participant },
        message: context.quotedMessage
      };
    }

    if (!originalMessage) {
      await sock.sendMessage(from, {
        text: "❌ Não encontrei essa mídia no cache. O /hidden precisa ser usado respondendo à mídia depois que o bot já a recebeu."
      }, { quoted: message });
      return true;
    }

    const mediaInfo = getMediaInfo(originalMessage);
    if (!mediaInfo) throw new Error("A mensagem citada não contém uma mídia compatível.");

    // 4. Baixa e 5. envia como mídia normal
    const buffer = await downloadMedia(sock, originalMessage, mediaInfo);
    await sendMedia(sock, from, message, buffer, mediaInfo);

    console.log(`✅ Mídia revelada com sucesso para: ${from}`);

  } catch (error) {
    console.error("❌ Erro no /hidden:", error.message);

    await sock.sendMessage(from, {
      text: error.noData
        ? "❌ Essa mídia chegou sem os dados de download (provavelmente foi enviada antes de eu ligar). Peça para reenviarem e tente de novo."
        : "❌ Erro ao processar mídia. Talvez ela já tenha expirado."
    }, { quoted: message }).catch(() => {});
  }

  return true;
}

// ─── Exportação ──────────────────────────────────────────────────────────────
handleHidden.cacheMessage = cacheMessage; // o index.js chama a cada mensagem recebida

module.exports = handleHidden;
