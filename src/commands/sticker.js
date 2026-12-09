"use strict";

// ─── Dependências ────────────────────────────────────────────────────────────
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const WebP                = require("node-webpmux");
const { spawn }           = require("child_process");
const { randomBytes }     = require("crypto");
const fs                  = require("fs/promises");
const path                = require("path");
const os                  = require("os");

// Pacote que envia a figurinha com áudio (já instala o patch do protobuf sozinho
// e converte vídeo → WebP + áudio Ogg/Opus). Fixe a versão no package.json: "1.0.1"
const { sendSoundSticker } = require("wa-sound-sticker");

// ─── Configurações ───────────────────────────────────────────────────────────
const CFG = Object.freeze({
    AUTHOR        : "By: Bunny Ghost",
    EMOJIS        : ["🤩"],
    SIZE          : 512,       // tamanho exigido pelo WhatsApp
    QUALITY       : 75,        // qualidade do WebP estático
    FPS           : 10,        // FPS do WebP animado
    MAX_SECS      : 6,         // duração máxima da figurinha normal (animada)
    AUDIO_MAX_SECS: 10,        // duração máxima da figurinha com áudio (/sa)
    FFMPEG_TO     : 30_000,    // timeout por conversão (ms)
});

// Arquivo com apelidos personalizados dos usuários
const PREFS_PATH = path.join(process.cwd(), "prefs.json");

// Pasta temporária única desta sessão (evita conflito entre conversões simultâneas)
const TMP_DIR = path.join(os.tmpdir(), `sticker-bot-${randomBytes(4).toString("hex")}`);

// Garante que a pasta temporária exista antes de escrever arquivos
const ensureTmp = async () => {
    try   { await fs.access(TMP_DIR); }
    catch { await fs.mkdir(TMP_DIR, { recursive: true }); }
};

// ─── Motor de Conversão (FFmpeg) ─────────────────────────────────────────────
// Executa o FFmpeg e devolve o stdout como Buffer.
// - Se `inputBuf` for Buffer → envia pelo stdin (mais rápido para imagem).
// - Se for `undefined`      → espera um arquivo em disco (usado para vídeo).
function ffmpeg(args, inputBuf) {
    return new Promise((resolve, reject) => {
        const isBuffer = Buffer.isBuffer(inputBuf);
        const proc = spawn("ffmpeg", args, {
            stdio: [isBuffer ? "pipe" : "ignore", "pipe", "pipe"]
        });

        const out = [];
        const err = [];
        let settled = false;

        // Mata o processo se estourar o tempo limite
        const timer = setTimeout(() => {
            proc.kill("SIGKILL");
            if (!settled) { settled = true; reject(new Error("FFMPEG_TIMEOUT")); }
        }, CFG.FFMPEG_TO);

        proc.stdout.on("data", c => out.push(c));
        proc.stderr.on("data", c => err.push(c));

        // Evita crash caso o FFmpeg não esteja instalado no sistema
        proc.on("error", (e) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error(`FFMPEG_SPAWN_FAIL: ${e.message}`));
        });

        proc.on("close", code => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code === 0) return resolve(Buffer.concat(out));
            const tail = Buffer.concat(err).toString("utf8").slice(-400);
            reject(new Error(`FFMPEG_ERR(${code}): ${tail}`));
        });

        if (isBuffer) {
            proc.stdin.on("error", () => {});   // suprime EPIPE caso o FFmpeg feche antes
            proc.stdin.end(inputBuf);
        }
    });
}

// Algumas versões do FFmpeg deixam bytes sobrando no fim do WebP quando a saída é um pipe,
// e isso quebra a leitura do EXIF ("Reached end while reading chunk header").
// O cabeçalho RIFF informa o tamanho real do arquivo: cortamos o que passar dele.
function trimRiff(buf) {
    if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF") {
        const size = buf.readUInt32LE(4) + 8;
        if (size < buf.length) return buf.subarray(0, size);
    }
    return buf;
}

// Converte imagem/vídeo → WebP 512×512 mantendo proporção e fundo transparente
async function processMedia(buf, isVideo) {
    // Encaixa o conteúdo em 512×512 sem cortar e preenche o resto com transparência
    const filter =
        `scale=${CFG.SIZE}:${CFG.SIZE}:force_original_aspect_ratio=decrease,` +
        `format=rgba,` +
        `pad=${CFG.SIZE}:${CFG.SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;

    // Imagem estática: tudo em memória (mais rápido)
    if (!isVideo) {
        return trimRiff(await ffmpeg([
            "-y", "-i", "pipe:0",
            "-vf", filter,
            "-pix_fmt", "yuva420p",
            "-quality", String(CFG.QUALITY),
            "-f", "webp", "pipe:1"
        ], buf));
    }

    // Vídeo/GIF: precisa de arquivo em disco (FFmpeg não aceita vídeo via stdin)
    await ensureTmp();
    const id  = randomBytes(4).toString("hex");
    const inp = path.join(TMP_DIR, `in-${id}`);
    const out = path.join(TMP_DIR, `out-${id}.webp`);

    await fs.writeFile(inp, buf);

    try {
        await ffmpeg([
            "-y", "-i", inp,
            "-vf", `${filter},fps=${CFG.FPS}`,
            "-vcodec", "libwebp",
            "-lossless", "0",
            "-q:v", "40",
            "-loop", "0",
            "-t", String(CFG.MAX_SECS),
            "-preset", "picture",
            "-an",                              // remove áudio (sticker animado padrão)
            "-vsync", "0",
            out
        ]);
        return await fs.readFile(out);
    } finally {
        // Sempre apaga os temporários, mesmo em caso de falha
        await Promise.allSettled([
            fs.unlink(inp).catch(() => {}),
            fs.unlink(out).catch(() => {})
        ]);
    }
}

// ─── Injeção de Metadados (EXIF) ─────────────────────────────────────────────
// Insere pack, autor e emojis no WebP via bloco EXIF (formato lido pelo WhatsApp)
async function withMetadata(buf, pack, author) {
    const img = new WebP.Image();
    await img.load(buf);

    const json = {
        "sticker-pack-id"       : randomBytes(16).toString("hex"),
        "sticker-pack-name"     : pack,
        "sticker-pack-publisher": author,
        "emojis"                : CFG.EMOJIS
    };

    const jsonStr = JSON.stringify(json);
    const jsonLen = Buffer.byteLength(jsonStr);

    // Cabeçalho TIFF little-endian + tag do WhatsApp, seguido do JSON
    const exif = Buffer.alloc(22 + jsonLen);
    exif.write("II\x2A\x00\x08\x00\x00\x00\x01\x00\x41\x57\x07\x00", 0, "binary");
    exif.writeUInt32LE(jsonLen, 14);
    exif.writeUInt32LE(22, 18);
    exif.write(jsonStr, 22);

    img.exif = exif;
    return await img.save(null);
}

// ─── Handler Principal ────────────────────────────────────────────────────────
async function handleSticker(sock, msg, from, content = "", withAudio = false) {
    try {
        // ── Localiza a mídia (resposta a mensagem ou envio direto) ──────────
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const m      = quoted || msg.message;
        const target = m?.viewOnceMessageV2?.message || m?.viewOnceMessage?.message || m;

        const hasVideo = !!target?.videoMessage;
        const hasImage = !!target?.imageMessage;
        const isGif    = hasImage && target.imageMessage.mimetype?.includes("gif");
        const isVideo  = hasVideo || isGif;   // precisa de pipeline de vídeo

        if (!hasImage && !hasVideo) return;

        // Avisa o usuário que o /sa foi usado em algo que não é vídeo
        if (withAudio && !isVideo) {
            await sock.sendMessage(
                from,
                { text: "⚠️ /sa funciona só com vídeos. Gerando figurinha normal." },
                { quoted: msg }
            ).catch(() => {});
        }

        // Sinaliza processamento
        await sock.sendMessage(from, { react: { text: "⏳", key: msg.key } }).catch(() => {});

        // ── Download da mídia ───────────────────────────────────────────────
        // O tipo do download precisa bater com o tipo real da mensagem.
        // GIF chega como imageMessage → baixa como "image".
        const mediaData = hasVideo ? target.videoMessage : target.imageMessage;
        const mediaType = hasVideo ? "video" : "image";
        const stream    = await downloadContentFromMessage(mediaData, mediaType);

        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const mediaBuf = Buffer.concat(chunks);
        if (!mediaBuf.length) throw new Error("Download vazio");

        // ── Define pack e autor ─────────────────────────────────────────────
        const userName = msg.pushName || "User";
        const sender   = msg.key.participant || msg.key.remoteJid || from;

        let userAlias = null;
        try {
            const data = JSON.parse(await fs.readFile(PREFS_PATH, "utf-8"));
            userAlias = data[sender];
        } catch { /* arquivo inexistente ou corrompido → sem apelido */ }

        const args        = content.split("|");
        const finalPack   = args[1]?.trim() || CFG.AUTHOR;
        const finalAuthor = args[2]?.trim() || userAlias || userName;

        // ── FLUXO COM ÁUDIO (/sa) ───────────────────────────────────────────
        if (withAudio && isVideo) {
            try {
                await ensureTmp();
                const videoPath = path.join(TMP_DIR, `v-${randomBytes(4).toString("hex")}.mp4`);
                await fs.writeFile(videoPath, mediaBuf);

                try {
                    // O pacote converte o vídeo, extrai o áudio e envia tudo em UMA mensagem
                    await sendSoundSticker(sock, from, {
                        filePath      : videoPath,
                        useVideoAudio : true,
                        fit           : "cover",
                        maxDurationSec: CFG.AUDIO_MAX_SECS,
                        packName      : finalPack,
                        publisher     : finalAuthor,
                        emojis        : CFG.EMOJIS,
                        quoted        : msg           // responde citando o pedido, como o /s
                    });
                } finally {
                    await fs.unlink(videoPath).catch(() => {});
                }

                await sock.sendMessage(from, { react: { text: "✅", key: msg.key } }).catch(() => {});
                return;

            } catch (audioErr) {
                // Vídeo sem áudio (ou envio falhou): avisa e cai para a figurinha normal
                console.warn(`[sticker] Falha no /sa, gerando figurinha sem áudio: ${audioErr.message}`);

                await sock.sendMessage(
                    from,
                    { text: "⚠️ Não consegui colocar áudio (o vídeo tem som?). Mandei a figurinha normal." },
                    { quoted: msg }
                ).catch(() => {});
            }
        }

        // ── FLUXO PADRÃO (figurinha sem áudio) ──────────────────────────────
        const webp         = await processMedia(mediaBuf, isVideo);
        const finalSticker = await withMetadata(webp, finalPack, finalAuthor);

        await sock.sendMessage(from, { sticker: finalSticker }, { quoted: msg });
        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } }).catch(() => {});

    } catch (e) {
        console.error("[sticker] Erro:", e.message);
        await sock.sendMessage(from, { react: { text: "❌", key: msg.key } }).catch(() => {});
    }
}

module.exports = handleSticker;
