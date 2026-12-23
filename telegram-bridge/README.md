# Telegram ↔ Claude Code

Mały bot, który przekazuje wiadomości z Telegrama do Claude Code uruchomionego na Twoim komputerze (MacBook) i odsyła odpowiedzi. Nie wymaga publicznego adresu ani otwartych portów (long polling).

## Wymagania

- Node.js 18+ (zalecane 22+): `node -v`
- Claude Code zainstalowany i zalogowany na Macu: `claude --version`, a w razie potrzeby `claude` i zaloguj się
- Konto Telegram

## Konfiguracja (jednorazowo)

1. W Telegramie napisz do **@BotFather** → `/newbot` → zapisz token.
2. Sprawdź swoje ID przez **@userinfobot**.
3. W tym folderze:
   ```bash
   cp .env.example .env
   open -e .env   # uzupełnij TELEGRAM_BOT_TOKEN, ALLOWED_USER_IDS, CLAUDE_WORKDIR
   ```

## Uruchomienie

```bash
cd telegram-bridge
npm start
```

Zostaw okno Terminala otwarte. Napisz do swojego bota w Telegramie `/help`.

## Komendy w Telegramie

- `/new` – nowa rozmowa (czyści kontekst)
- `/status` – katalog, tryb uprawnień i ID sesji
- `/help` – pomoc
- dowolny inny tekst – trafia do Claude, a rozmowa jest kontynuowana w ramach sesji czatu

## Bezpieczeństwo — przeczytaj

- Bot odpowiada **tylko** ID z `ALLOWED_USER_IDS`. Każdy inny nadawca jest ignorowany.
- Claude działa z Twoimi uprawnieniami na Macu i może czytać i edytować pliki w `CLAUDE_WORKDIR`. Ogranicz folder, a nie wskazuj całego dysku.
- Tryb `acceptEdits` pozwala na edycje plików bez pytania. Komendy shell są odrzucane, chyba że dodasz je do `CLAUDE_ALLOWED_TOOLS` (np. tylko `git status`).
- Token bota traktuj jak hasło. Jeśli wyciekł, wygeneruj nowy w @BotFather (`/revoke`).
- Nie wrzucaj `.env` ani `state.json` do repozytorium (są w `.gitignore`).

## Ograniczenia

- Bot działa tylko, gdy Mac jest włączony, nie śpi i ma internet. Na czas pracy możesz użyć `caffeinate -i` w Terminalu.
- Długie zadania mogą trwać do `CLAUDE_TIMEOUT_MS` (domyślnie 15 min).
- Sesje są trzymane w `state.json`. Po `/new` zaczynasz od czystej rozmowy.
