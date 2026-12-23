#!/usr/bin/env node
// Most Telegram <-> Claude Code (CLI, tryb headless `claude -p`).
// Bez zależności zewnętrznych: wymaga Node.js 18+ (zalecane 22+).
// Działa przez long polling, więc nie potrzebuje publicznego adresu ani otwartych portów.

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- konfiguracja (zmienne środowiskowe) ----------
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const API_BASE = (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/$/, "");
const ALLOWED_IDS = new Set(
  (process.env.ALLOWED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
const WORKDIR = process.env.CLAUDE_WORKDIR || process.cwd();
// acceptEdits: Claude może edytować pliki bez pytania; komendy shell nadal wymagają zgody
// (w trybie headless oznacza to odmowę, chyba że dodasz je w CLAUDE_ALLOWED_TOOLS).
const PERMISSION_MODE = process.env.CLAUDE_PERMISSION_MODE || "acceptEdits";
const ALLOWED_TOOLS = process.env.CLAUDE_ALLOWED_TOOLS || ""; // np. "Bash(git status:*) Read Edit"
const MODEL = process.env.CLAUDE_MODEL || "";
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 15 * 60 * 1000);
const STATE_FILE = process.env.BRIDGE_STATE_FILE || path.join(__dirname, "state.json");

if (!TOKEN) {
  console.error("Brak TELEGRAM_BOT_TOKEN. Ustaw go w .env lub w zmiennych środowiskowych.");
  process.exit(1);
}
if (ALLOWED_IDS.size === 0) {
  console.error("Brak ALLOWED_USER_IDS. Bez listy dozwolonych użytkowników bot nie wystartuje.");
  process.exit(1);
}

// ---------- stan: session_id Claude na czat ----------
let state = { sessions: {} };
if (existsSync(STATE_FILE)) {
  try {
    state = JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    console.error("Nie udało się odczytać state.json, zaczynam od zera.");
  }
}
async function saveState() {
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

// ---------- Telegram API ----------
async function tg(method, body = {}, timeoutMs = 60_000) {
  const res = await fetch(`${API_BASE}/bot${TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
  return data.result;
}

async function sendText(chatId, text) {
  // Telegram przyjmuje max 4096 znaków na wiadomość.
  const LIMIT = 4000;
  const chunks = [];
  let rest = text || "(pusta odpowiedź)";
  while (rest.length > LIMIT) {
    let cut = rest.lastIndexOf("\n", LIMIT);
    if (cut < LIMIT / 2) cut = LIMIT;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  for (const c of chunks) {
    await tg("sendMessage", { chat_id: chatId, text: c, disable_web_page_preview: true });
  }
}

// ---------- wywołanie Claude Code ----------
function runClaude(prompt, sessionId) {
  const args = ["-p", "--output-format", "json", "--permission-mode", PERMISSION_MODE];
  if (ALLOWED_TOOLS) args.push("--allowedTools", ALLOWED_TOOLS);
  if (MODEL) args.push("--model", MODEL);
  if (sessionId) args.push("--resume", sessionId);

  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, { cwd: WORKDIR, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`Przekroczono limit czasu (${Math.round(TIMEOUT_MS / 60000)} min).`));
    }, TIMEOUT_MS);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Nie można uruchomić "${CLAUDE_BIN}": ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const json = JSON.parse(out);
        if (json.is_error || json.subtype?.startsWith("error")) {
          return reject(new Error(json.result || `Błąd Claude (kod ${code}).`));
        }
        resolve({ text: json.result ?? "", sessionId: json.session_id });
      } catch {
        reject(new Error(`Claude zwrócił nieoczekiwaną odpowiedź (kod ${code}):\n${(err || out).slice(0, 1000)}`));
      }
    });
    child.stdin.end(prompt);
  });
}

// ---------- kolejka per czat (żeby nie wznawiać tej samej sesji równolegle) ----------
const queues = new Map();
function enqueue(chatId, job) {
  const prev = queues.get(chatId) || Promise.resolve();
  const next = prev.then(job).catch((e) => console.error("Błąd zadania:", e));
  queues.set(chatId, next);
  next.finally(() => {
    if (queues.get(chatId) === next) queues.delete(chatId);
  });
}

async function withTyping(chatId, fn) {
  const send = () => tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  send();
  const iv = setInterval(send, 4000);
  try {
    return await fn();
  } finally {
    clearInterval(iv);
  }
}

// ---------- obsługa wiadomości ----------
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const userId = String(msg.from?.id ?? "");
  const text = (msg.text || "").trim();

  if (!ALLOWED_IDS.has(userId)) {
    console.warn(`Odrzucono wiadomość od nieautoryzowanego ID ${userId}`);
    return; // nie odpowiadamy, żeby nie zdradzać, że bot działa
  }
  if (!text) return;

  if (text === "/start" || text === "/help") {
    return sendText(
      chatId,
      "Piszesz tutaj do Claude Code działającego na Twoim komputerze.\n\n" +
        "/new – rozpocznij nową rozmowę (wyczyść kontekst)\n" +
        "/status – pokaż katalog roboczy i stan sesji\n" +
        "/help – ta pomoc\n\n" +
        "Każda inna wiadomość trafi do Claude.",
    );
  }
  if (text === "/new") {
    delete state.sessions[chatId];
    await saveState();
    return sendText(chatId, "Zaczynam nową rozmowę.");
  }
  if (text === "/status") {
    const sid = state.sessions[chatId];
    return sendText(
      chatId,
      `Katalog: ${WORKDIR}\nTryb uprawnień: ${PERMISSION_MODE}\nSesja: ${sid ? sid : "brak (nowa rozmowa)"}`,
    );
  }

  enqueue(chatId, async () => {
    try {
      const reply = await withTyping(chatId, () => runClaude(text, state.sessions[chatId]));
      if (reply.sessionId) {
        state.sessions[chatId] = reply.sessionId;
        await saveState();
      }
      await sendText(chatId, reply.text);
    } catch (e) {
      await sendText(chatId, `Błąd: ${e.message}`).catch(() => {});
    }
  });
}

// ---------- pętla long polling ----------
async function main() {
  const me = await tg("getMe");
  console.log(`Bot @${me.username} działa. Katalog: ${WORKDIR}. Dozwolone ID: ${[...ALLOWED_IDS].join(", ")}`);

  let offset = 0;
  let backoff = 1000;
  for (;;) {
    try {
      const updates = await tg("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, 35_000);
      backoff = 1000;
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message) handleMessage(u.message).catch((e) => console.error(e));
      }
    } catch (e) {
      console.error("Błąd pobierania aktualizacji:", e.message);
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
