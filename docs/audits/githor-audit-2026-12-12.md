# Аудит githor — 2026-12-12

База: `d6b3b6e` (main). Аудит лише на читання: код, конфігурацію й залежності не змінювали.

## Зведена таблиця

| ID | Назва | Пріоритет | Тип | Оцінка |
|----|-------|-----------|-----|--------|
| GH-C1 | Ізолювати запуски Claude Code в агентах: огляд може редагувати робоче дерево користувача, а worktree з PR підтягує налаштування з голови PR | Critical | Security | M |
| GH-C2 | Не дозволяти, щоб force-push після ребейсу затирав на origin коміти, яких немає в локальній гілці | Critical | Bug | S |
| GH-H1 | Не падати від некоректного запиту: шлях `//` з будь-якого сайту або токен не з ASCII завершує процес | High | Security | S |
| GH-H2 | Виконувати Stop для агента на кожному етапі, а не лише поки працює Claude Code | High | Bug | M |
| GH-H3 | Пустити процеси агентів через Runner: таймаут, kill усього дерева, прибирання під час завершення | High | Tech debt | M |
| GH-H4 | Пропускати всі записи в репозиторій користувача через чергу записів цього репозиторію | High | Bug | S |
| GH-M1 | Clean merged branches: показувати, скільки комітів є лише в «gone»-гілці, і не видаляти через `-D` гілку, яку сторінка надіслала як «merged» | Medium | Bug | M |
| GH-M2 | Ребейс: не переносити гілку, яку checkout-нуто в іншому worktree | Medium | Bug | S |
| GH-M3 | Передавати промпт агента через stdin, а не argv (E2BIG на Linux із великими логами CI) | Medium | Bug | S |
| GH-M4 | Покрити тестами критичні шляхи: HTTP на некоректних запитах, гейти `confirmed` у `api.ts`, Stop, ребейс з origin попереду | Medium | Tech debt | M |
| GH-L1 | Windows: `.cmd`-програми (claudestrator, code) не запускаються без shell, `explorer` повертає 1 навіть після успіху | Low | Bug | S |
| GH-L2 | Pull requests: відкидати застарілу відповідь після швидкого перемикання вкладок | Low | Bug | S |
| GH-L3 | Не опитувати `runs` кожні 2 с у прихованій вкладці; обмежити кількість завершених запусків у пам'яті | Low | Performance | S |
| GH-L4 | Не залишати токен сесії в історії браузера, stdout і argv | Low | Security | S |
| GH-L5 | Тримати worktree агентів у приватному каталозі користувача, а не в спільному `/tmp` на Linux | Low | Security | S |
| GH-L6 | Прибрати дублікати й непотрібне: `ApiError` у `checkouts.ts`, чотири копії `obj`/`str`, `MODELS` і `FIX_CHECKS_SCENARIO` на сервері й на сторінці, невикористаний метод `openUrl` | Low | Tech debt | S |

## Охоплення та метод

**Що прочитано повністю:** `CLAUDE.md`, `.claude/rules/` (security, principles, ai-rules, git-ops, errors,
typescript, testing — у частині, що стосується аудиту), `docs/plans/githor-plan.md` (рішення й контракт плагіна),
`library.yaml`, `package.json`, `scripts/build.mjs`, увесь `src/` (`cli.ts`, `server/*`, `shared/api.ts`, `ui/*`),
`test/agents.test.ts` (ребейс, fork, Claudestrator) і `test/http.test.ts`; решту тестів переглянуто за назвами та
результатами прогону.

**Прогони** (з кореня репозиторію):

| Команда | Результат |
|---------|-----------|
| `npm run lint` | чисто |
| `npm run typecheck` | чисто (сервер і сторінка) |
| `npm test` | 40/40 pass, ~7 с (зібрав `dist/`, він у `.gitignore`) |
| `npm audit --omit=dev` | 0 вразливостей |
| окремий скрипт на зібраному `dist/src/server/http.js` | підтвердила GH-H1: обидва запити завершують процес (`TypeError: Invalid URL`, `RangeError: Input buffers must have the same byte length`), Node v24.15.0 |
| `claude --help` | підтвердив, що `--allowedTools` лише дозволяє без запиту, а набір інструментів обмежує `--tools`; є `--setting-sources`, `--strict-mcp-config`, `--restricted` (для GH-C1) |

**Що не запускали:** dev-сервер на реальних репозиторіях, агентів, `gh` і будь-що, що пише в git, — так вимагає бриф.

### Перевірено, проблем не знайдено

- **Токен:** `randomBytes(24)` (CSPRNG), `cli.ts:89`. Передається лише в заголовку `x-githor-token`, порівнюється
  через `timingSafeEqual` (`http.ts:25,65`; про перевірку довжини див. GH-H1). Сторінка прибирає токен з адресного
  рядка через `history.replaceState` і зберігає в `sessionStorage` (`ui/api.ts:4-11`).
- **DNS-rebinding:** `Host` має точно дорівнювати `127.0.0.1:<port>` або `localhost:<port>` (`http.ts:60`). Сервер
  слухає лише `127.0.0.1` (`http.ts:92`).
- **CSRF і CORS:** заголовків `Access-Control-*` немає. Preflight для `x-githor-token` отримує 405 (`http.ts:63,82`),
  тож чужий сайт не може надіслати заголовок, а «простий» POST без нього отримує 403. Тіло запиту читається лише
  після перевірки токена й має ліміт 1 МБ (`http.ts:13,65-71`). Відповіді мають `no-store`, `nosniff`,
  `referrer-policy: no-referrer`, а `index.html` — CSP (`http.ts:14,54,87`).
- **Статика:** ім'я файлу проходить regex `^[a-z.]+$` і має бути відомого типу, тож `..` дає 404
  (`http.ts:83-84`; є тест).
- **`serve --embed`:** порт і токен потрапляють лише до батьківського процесу через stdout. Звертатися до сервера
  може лише той, хто має токен; Claudestrator передає його в `src` iframe (план, рядок 63).
- **Opener:** відкриває лише `https://github.com` (`opener.ts:16-25`). Каталог береться тільки з відомого
  репозиторію (`checkouts.ts:152-155`), аргументи передаються масивом.
- **Імена з GitHub і зі сторінки в git:** вони або йдуть після `--` (`checkouts.ts:228,251`; `authoring.ts:106,135-136`;
  `agents.ts:153,155`), або мають префікс `refs/heads/`, `refs/remotes/origin/`, `+refs/heads/…:` (fetch, merge,
  rev-parse, push). Без `--` лише `git switch <branch>` (`checkouts.ts:239`), але перед ним стоїть перевірка
  `show-ref refs/heads/<branch>` (`:237`), а `git branch` не створює гілок з `-` на початку. Атаки через це не видно.
- **Оновлення без втрат:** `pull --ff-only` (`checkouts.ts:194`), `fetch origin main:main` (`:205`, git відмовляє
  для checkout-нутої гілки й для не-ff оновлення). `deleteBranch` спершу пробує `-d`, а `-D` виконує лише після
  другого підтвердження (`checkouts.ts:245-255`, `ui/checkouts.tsx:50-57`). Коміт містить лише вибрані шляхи
  з `--literal-pathspecs`. Push ніде не виконується з force, крім ребейсу з lease (див. GH-C2).
- **gh:** один GraphQL-запит дає лічильники всіх вкладок і 100 PR (`github.ts:32-36,247-257`). Типи власників
  кешуються (`:237-245`), пошук кешується на 15 с, акаунти — за mtime файлу `hosts.yml`. N+1 немає.
- **Паралелізм читання:** `limit(8)` на репозиторій (`checkouts.ts:79,103`), `GIT_OPTIONAL_LOCKS=0`,
  `GIT_TERMINAL_PROMPT=0`, `GH_PROMPT_DISABLED=1` (`exec.ts:28-35`). Таймаут є в кожному виклику Runner (30 с,
  мережеві — 120 с).
- **Writer** (коміт і текст PR) запускає Claude Code з `--tools ''`, `--setting-sources ''`, порожнім MCP і
  промптом через stdin (`writer.ts:20-33,91`). Саме цей зразок варто перенести в агенти (GH-C1, GH-M3).
- **Кольори сторінки** беруться лише з токенів `--gh-*` (`styles.css:4-42`), у `.tsx` інлайн-кольорів немає.

### Не перевірено

- Чи справді хуки з `.claude/settings.json` worktree-а спрацьовують у `claude -p` (GH-C1): Claude Code на PR не
  запускали.
- Поведінка на Windows і Linux наживо (GH-L1, GH-M3) — висновки зроблено з коду й відомої поведінки Node.
- Сторона Claudestrator: як дашборд зберігає токен, `postMessage` і sidecar — це зона інших агентів.
- Ліміт довжини пошукового запиту GitHub, коли власників десятки (`github.ts:244,253`): `user:…`/`org:…`
  кваліфікатори, імовірно, в ліміт 256 символів не входять, але на реальному акаунті це не перевіряли.
- Попередніх аудитів githor немає, тож статусу знахідок 2026-12-09 для цієї зони немає.

---

## Critical

#### [GH-C1] Ізолювати запуски Claude Code в агентах: огляд може редагувати робоче дерево користувача, а worktree з PR підтягує налаштування з голови PR

- **Type:** Security
- **Priority:** Critical
- **Labels:** `audit`, `githor`, `agents`, `security`
- **Estimate:** M

**Problem** — `claudeArgs` запускає агента з `--permission-mode acceptEdits` і `--allowedTools <list>`
(`claude.ts:73-75`). `--allowedTools` лише прибирає запит дозволу для перелічених інструментів, але **не обмежує
набір**: для цього є `--tools` (так зроблено в `writer.ts:25`). Режим `acceptEdits` сам схвалює Edit/Write у
робочому каталозі. З цього випливає:

1. **Огляд PR (`READ_TOOLS`, «Change nothing») може писати файли в справжній checkout користувача.** Його `cwd` —
   це checkout (`agents.ts:83,131`), а якщо checkout-а немає, то **уся коренева тека з усіма репозиторіями**
   (`agents.ts:83`: `: this.#d.checkouts.root`). Огляд дозволено й для PR з форків (`agents.ts:79` перевіряє fork
   лише для інших типів), а агент читає diff через `gh pr diff`. Тож текст PR від будь-кого (prompt injection у
   diff, назві гілки чи описі) може змусити агента дописати, наприклад, `package.json`-скрипт, `Makefile` або
   `.envrc` у робочому дереві. Код виконається, щойно користувач запустить збірку. Це порушує інваріант
   git-ops.md «never in the user's working tree», і стоп-кран тут лише текст промпту.
2. **Fix failed checks / Resolve conflict / Rebase** працюють у worktree на голові PR (`agents.ts:262,138,151,221`).
   Їхні налаштування не ізольовано (немає `--setting-sources`, `--strict-mcp-config`), тож Claude Code читає
   `.claude/settings.json`, `.mcp.json` і `CLAUDE.md` **з гілки PR**. Будь-хто з правом push у репозиторій може
   покласти туди `hooks` або `permissions.allow`. У режимі `-p` діалогу довіри до робочої теки немає, тож хуки
   виконаються на машині користувача. Окремо промпт fix-checks вставляє сирі логи CI (`prompts.ts:22-23`), які
   контролює код PR, — ще один канал injection.
3. Правила-префікси `Bash(git diff:*)` і `Bash(git log:*)` (`claude.ts:69`) дозволяють і `--output=<path>`, тобто
   запис у будь-який файл. **Confidence: low** щодо того, чи Claude Code окремо блокує `--output`.

**Locations**
- `src/server/claude.ts:69-75` — `READ_TOOLS`/`EDIT_TOOLS` як allow-list, `acceptEdits`, без `--tools`,
  `--setting-sources`, MCP-ізоляції
- `src/server/agents.ts:83` — `cwd` огляду дорівнює checkout-у користувача або всій кореневій теці
- `src/server/agents.ts:131` — огляд з `READ_TOOLS` в `acceptEdits`
- `src/server/agents.ts:138,151,221` — агенти з правом запису в worktree на голові PR, налаштування з PR
- `src/server/prompts.ts:14-24` — логи CI без розмітки як недовірених даних

**Suggested fix**
1. У `claudeArgs` задавати точний набір через `--tools` (огляд: `Read,Grep,Glob` без Edit/Write; редагування:
   плюс `Edit,Write`). Додати `--setting-sources ''` (або лише `user`), `--strict-mcp-config --mcp-config
   '{"mcpServers":{}}'`, `--no-session-persistence`. Варто оцінити `--restricted`: він ігнорує файли налаштувань,
   тримає файлові інструменти в робочих теках і забороняє записи в git/settings без людини.
2. Огляд запускати не в checkout-і користувача і ніколи не в кореневій теці, а в detached worktree на голові PR
   (як fix-checks) або взагалі без файлового доступу: давати diff у промпті, як це робить writer.
3. Прибрати широкі `Bash(git …:*)`. Те, що агенту треба прочитати (diff, лог), githor збирає сам і передає в
   промпті, явно позначивши як недовірені дані.

**Acceptance criteria**
- [ ] Тест на `claudeArgs`: огляд отримує `--tools` без Edit/Write, а всі агенти — `--setting-sources` і MCP-ізоляцію
- [ ] Огляд ніколи не має `cwd` = `checkouts.root` або робоче дерево користувача (тест на фейковому spawner-і)
- [ ] Ручна перевірка: PR з `.claude/settings.json` з хуком `touch /tmp/pwned` → після Fix failed checks файлу немає

#### [GH-C2] Не дозволяти, щоб force-push після ребейсу затирав на origin коміти, яких немає в локальній гілці

- **Type:** Bug
- **Priority:** Critical
- **Labels:** `audit`, `githor`, `agents`, `data-loss`
- **Estimate:** S

**Problem** — Rebase спершу оновлює `refs/remotes/origin/<branch>` (`agents.ts:182-184`), бере `old` = локальна
гілка і `remote` = origin (`:190`), ребейзить **локальну** гілку й ставить lease = `remote` (`:245`). Перевірки, що
`remote` є предком `old`, немає: перевіряється лише, чи `onto` вже предок (`:192`). Тож якщо на origin є коміти,
яких немає локально, `push --force-with-lease=refs/heads/<b>:<remote>` (`:297-298`) **успішно** видаляє їх з
origin: lease збігається, бо githor сам щойно прочитав це значення. Діалог при цьому каже «refused if anyone pushed
to it since» (`ui/runs.tsx:106`) і показує лише `log onto..HEAD` (`agents.ts:247`), тобто нічого про те, що зникне.

Сценарій, типовий саме для githor: агент Fix failed checks пушить коміт у `feat/x` на origin (або рев'юер тисне
«Commit suggestion» на GitHub). Локальна `feat/x` про це не знає (↓1). Користувач тисне Rebase…, потім
Force-push… — і фікс агента чи колеги зникає з гілки PR. Залишається хіба що в reflog чужих клонів. Тест
`rebase: a branch someone pushed to meanwhile is not replaced` (`test/agents.test.ts:192-204`) покриває лише push
*після* fetch.

**Locations**
- `src/server/agents.ts:184-192` — немає перевірки `merge-base --is-ancestor <remote> <old>`
- `src/server/agents.ts:244-248` — lease = щойно прочитаний `remote`
- `src/server/agents.ts:297-298` — force-push з цим lease
- `src/ui/runs.tsx:101-113` — підтвердження не показує, що буде втрачено, і обіцяє протилежне

**Suggested fix**
1. Після fetch: якщо `remote` існує і не є предком `old`, ребейс не починати. Варіанти: «origin has N commits that
   are not in your branch: update it first» або ребейзити від `remote`, коли локальна гілка — його предок
   (fast-forward).
2. У підтвердженні force-push показувати `git log <done>..<remote>`, тобто коміти, які зникнуть з origin (має бути
   порожньо).

**Acceptance criteria**
- [ ] Тест: origin `feat/x` на коміт попереду локальної → rebase завершується `failed` з поясненням, origin не змінено
- [ ] Тест: локальна гілка позаду origin без власних комітів → результат містить коміт з origin

---

## High

#### [GH-H1] Не падати від некоректного запиту: шлях `//` з будь-якого сайту або токен не з ASCII завершує процес

- **Type:** Security
- **Priority:** High
- **Labels:** `audit`, `githor`, `http`, `availability`
- **Estimate:** S

**Problem** — `answer` — async-функція, яку викликають як `void answer(req, res)` (`http.ts:50`). Будь-який throw
у ній стає unhandled rejection, а Node ≥ 15 на цьому завершує процес. Два тригери перевірено на зібраному
`dist/src/server/http.js` (Node 24.15):
- `GET //` з правильним Host → `new URL('//', 'http://127.0.0.1:p')` кидає `TypeError: Invalid URL` (`http.ts:61`).
  Такий запит робить будь-яка сторінка в браузері: `<img src="http://127.0.0.1:PORT//">`. Порт випадковий, але
  localhost сканується з браузера, а Firefox і Safari такі запити не блокують.
- `x-githor-token` з 32 символів, де є байт ≥ 0x80 → довжини рядків рівні, а буферів ні → `timingSafeEqual` кидає
  `RangeError` (`http.ts:25`). Так може зробити будь-який локальний процес.

Що це коштує: падає githor або sidecar у Claudestrator. Агенти, що працюють, зупиняються посеред роботи, worktree
лишаються в `/tmp`, процеси `claude` стають сиротами (див. GH-H3).

**Locations**
- `src/server/http.ts:50` — `void answer(...)` без `.catch`
- `src/server/http.ts:61` — `new URL` на сирому `req.url`
- `src/server/http.ts:25` — порівнюється довжина рядків, а не байтів

**Suggested fix**
1. `http.createServer((req, res) => answer(req, res).catch((e) => { log(...); if (!res.headersSent) send(res, 400, …); }))`.
2. `sameToken`: порівнювати `Buffer`-и й перевіряти `a.length === b.length` уже на буферах (або хеш обох сторін).
3. Розбір URL загорнути в try і на помилці відповідати 400.

**Acceptance criteria**
- [ ] У `test/http.test.ts` запити `GET //` і токен з не-ASCII байтом отримують 4xx, а сервер далі відповідає

#### [GH-H2] Виконувати Stop для агента на кожному етапі, а не лише поки працює Claude Code

- **Type:** Bug
- **Priority:** High
- **Labels:** `audit`, `githor`, `agents`, `cancellation`
- **Estimate:** M

**Problem** — `stop()` вбиває лише `e.live`, тобто процес Claude Code, якщо він зараз іде, і одразу викликає
`#end('stopped')` → `#cleanup` (`agents.ts:303-307,113-120`). Сама асинхронна функція `#direct`/`#rebase` не
дізнається про зупинку й іде далі. Якщо Stop натиснули під час `fetching`, `reading the failed checks`,
`merging` або між кроками ребейсу, `#cleanup` нічого не робить (`e.worktree` ще `null`, `:318-319`), а потім:
- створюється worktree (`:194-197`, `:262-263`), і **його вже ніхто не видалить**;
- запускається Claude Code з `EDIT_TOOLS` (`:138`, `:221`) — після того, як користувач сказав «Stop»;
- у ребейсі гілку користувача **переносять** (`update-ref` / `reset --keep`, `:232-241`), хоча запуск у списку
  вже «stopped».

Під час роботи Claude Code `#cleanup` виконує `worktree remove --force` одночасно з процесом, який ще завершується
після SIGTERM (`:306-307,321`). Це гонка, і шум у логах.

**Locations**
- `src/server/agents.ts:303-307` — `stop`
- `src/server/agents.ts:113-120,317-323` — `#end`/`#cleanup` не чекають на виконавця
- `src/server/agents.ts:128-158,180-249` — жодної перевірки «зупинено» між кроками

**Suggested fix** — завести `AbortController` на запуск. Перед кожним кроком перевіряти `signal.aborted` (або
`throwIfAborted`), передавати сигнал у spawner і Runner. Прибирати worktree у `finally` виконавця, а не в `#end`,
щоб він видалявся після завершення процесу і за будь-якого виходу.

**Acceptance criteria**
- [ ] Тест: Stop під час fetch → Claude Code не запускається, гілка не рухається, worktree немає
- [ ] Тест: Stop під час Claude Code → worktree видаляється лише після його завершення

#### [GH-H3] Пустити процеси агентів через Runner: таймаут, kill усього дерева, прибирання під час завершення

- **Type:** Tech debt
- **Priority:** High
- **Labels:** `audit`, `githor`, `exec`, `reliability`
- **Estimate:** M

**Problem** — Інваріант `CLAUDE.md` такий: «Every process runs through the Runner … with an argument array and a
timeout». `processSpawner` викликає `spawn` напряму (`claude.ts:19-52`) і порушує його:
- **таймауту немає**: агент, що завис (чекає мережу, нескінченний цикл), лишається `running` назавжди;
- `kill()` надсилає лише `SIGTERM` дочірньому процесу (`claude.ts:49`), без `SIGKILL` через паузу і без групи
  процесів, тож Bash-нащадки Claude Code переживають його. У `exec.ts:53-57` ескалація до SIGKILL є, але теж лише
  для прямого нащадка;
- коли githor завершується (`SIGINT`/`SIGTERM`, або закривається stdin у `--embed`), він робить `server.close()` →
  `process.exit` (`cli.ts:97-104`). Живі `claude` при цьому не вбиваються, а worktree не видаляються. При
  наступному старті `worktree prune` (`agents.ts:253`) їх не прибирає, бо каталоги в `/tmp` існують, і вони
  накопичуються;
- мапа `#runs` і до 1 МБ логу на кожен запуск зберігаються, доки користувач не натисне Dismiss (`agents.ts:20,60`).

**Locations**
- `src/server/claude.ts:19-52` — spawner поза Runner, без таймауту
- `src/cli.ts:97-104` — під час завершення агенти не зупиняються
- `src/server/agents.ts:252-255` — prune не видаляє каталоги, що лишилися
- `src/server/exec.ts:53-57` — kill лише прямого нащадка

**Suggested fix**
1. Додати до `Spawner` таймаут (наприклад, налаштовуваний, за замовчуванням 30–60 хв) і сигнал скасування.
   Запускати з `detached: true` і вбивати групу (`process.kill(-pid)`) з ескалацією до SIGKILL.
2. `Agents.shutdown()`: зупинити всі `running`, дочекатися їх, видалити worktree. Викликати до `process.exit`.
3. Під час старту видаляти каталоги `githor-worktrees/<repo>-*`, яких немає в `git worktree list`.
4. Обмежити кількість завершених запусків, що зберігаються (наприклад, 50).

**Acceptance criteria**
- [ ] Тест: Live, що завис, отримує `failed: timed out` після таймауту
- [ ] Тест: `shutdown()` вбиває живий процес і видаляє його worktree

#### [GH-H4] Пропускати всі записи в репозиторій користувача через чергу записів цього репозиторію

- **Type:** Bug
- **Priority:** High
- **Labels:** `audit`, `githor`, `git`, `concurrency`
- **Estimate:** S

**Problem** — git-ops.md вимагає: «Commands that write to one repository run one at a time for that repository».
Але кілька записів у `.git` користувача обходять `checkouts.write()`:
- агенти: `fetch` з refspec-ом, що оновлює `refs/remotes/*` (`agents.ts:182,261`), `worktree add/prune/remove`
  (`agents.ts:195,253,262,321`);
- `prDraft`: `fetch` двох refspec-ів (`authoring.ts:175`);
- дія `checkout` на PR: `gh pr checkout` перемикає гілку в робочому дереві користувача (`github.ts:271-273`,
  викликається з `api.ts:104`).

Сценарій: користувач тисне Fetch all (у черзі, `checkouts.ts:175,180`) і водночас запускає агента чи PR-чернетку
на тому ж репозиторії. Два `git fetch` борються за `refs/remotes/origin/*.lock`, і один падає з «cannot lock ref».
`gh pr checkout` одночасно з Commit… дає помилку `index.lock` або коміт на іншій гілці.

**Locations**
- `src/server/agents.ts:182,195,253,261-262,321`
- `src/server/authoring.ts:175`
- `src/server/github.ts:271-273` / `src/server/api.ts:104`

**Suggested fix** — загорнути ці виклики в `checkouts.write(repo, …)`. Для агентів передати їм ім'я репозиторію
(`localOf` уже його дає). Для `gh pr checkout` робити `checkouts.write(local, () => github.action(...))` у `api.ts`.

**Acceptance criteria**
- [ ] Фейковий runner у тесті фіксує, що fetch агента і `fetchAll` на одному репозиторії не перетинаються в часі

---

## Medium

#### [GH-M1] Clean merged branches: показувати, скільки комітів є лише в «gone»-гілці, і не видаляти через `-D` гілку, яку сторінка надіслала як «merged»

- **Type:** Bug
- **Priority:** Medium
- **Labels:** `audit`, `githor`, `checkouts`, `data-loss`
- **Estimate:** M

**Problem** — «gone»-гілки видаляються через `-D` (`checkouts.ts:228`), а кандидатом «gone» гілка стає саме тоді,
коли її **немає** в історії default-гілки (`:214`: `b.merged ? 'merged' : 'gone'`). Тобто force-видалення
отримують тільки гілки з комітами, яких немає в main. Серед них і закритий без merge PR, чию віддалену гілку
видалили, і локальні коміти, зроблені після останнього push. Сторінка лише загально попереджає й не позначає їх за
замовчуванням (`ui/checkouts.tsx:126,160`), але не каже, **скільки** комітів і чи вони є в main як squash.

Друге: сервер перераховує кандидатів і бере `why` зі **свого** розрахунку, а не зі сторінкового (`checkouts.ts:222,228`).
Якщо гілка, яку людина позначила як «merged — nothing is lost», між діалогом і кліком стала «gone» (наприклад,
`origin/main` перезаписали), вона піде через `-D` без попередження.

**Locations**
- `src/server/checkouts.ts:210-233`
- `src/ui/checkouts.tsx:125-180`

**Suggested fix**
1. Для «gone» рахувати `rev-list --count origin/<base>..<branch>` і перевіряти squash через `git cherry` або
   patch-id. Віддавати на сторінку `unique: N`, показувати N і пропонувати `-D` лише з окремою позначкою.
2. У `cleanBranches` відмовляти (`left as it is`), якщо `cur.why !== c.why`.

**Acceptance criteria**
- [ ] Тест: кандидат, надісланий як `merged`, що тепер `gone`, не видаляється
- [ ] Тест: `cleanCandidates` повертає кількість унікальних комітів для «gone»

#### [GH-M2] Ребейс: не переносити гілку, яку checkout-нуто в іншому worktree

- **Type:** Bug
- **Priority:** Medium
- **Labels:** `audit`, `githor`, `agents`, `git`
- **Estimate:** S

**Problem** — Наприкінці ребейсу перевіряється лише головне робоче дерево (`now.branch === branch`,
`agents.ts:233-234`). В інших випадках гілка рухається через `git update-ref` (`:239`), який, на відміну від
`git branch -f`, **не** відмовляє, коли гілку checkout-нуто в іншому worktree користувача. Тоді HEAD того worktree
стрибає на ребейзнутий коміт, а індекс і файли лишаються старими. `git status` там показує «зміни», що відкочують
main, і `commit -a` закомітить цей відкат.

**Locations**
- `src/server/agents.ts:232-241`

**Suggested fix** — перед `update-ref` перевірити `git worktree list --porcelain` на `branch refs/heads/<b>`. Якщо
гілку знайдено в іншому worktree, завершити з помилкою або виконати `reset --keep` у тому worktree.

**Acceptance criteria**
- [ ] Тест: гілку checkout-нуто в додатковому worktree → rebase не рухає її і пояснює чому

#### [GH-M3] Передавати промпт агента через stdin, а не argv (E2BIG на Linux із великими логами CI)

- **Type:** Bug
- **Priority:** Medium
- **Labels:** `audit`, `githor`, `agents`
- **Estimate:** S
- **Confidence:** low (не відтворено; Linux обмежує один аргумент `MAX_ARG_STRLEN` = 128 КБ)

**Problem** — Промпт передається як `-p <prompt>` в argv (`claude.ts:74`). У Fix failed checks туди потрапляють
останні 300 рядків **кожного** проваленого run-а без обмеження загального розміру (`github.ts:351`,
`agents.ts:137-138`). Два-три run-и з довгими рядками (стектрейси, минифікований вивід) перевищують 128 КБ на
Linux, `spawn` падає з `E2BIG`, і запуск закінчується `Claude Code ended with -1`, а користувач не розуміє чому.
До того ж argv видно в `ps` іншим користувачам машини. Writer уже передає промпт через stdin (`writer.ts:91`).

**Locations**
- `src/server/claude.ts:22,74`
- `src/server/github.ts:347-353`
- `src/server/agents.ts:137-138`

**Suggested fix** — передавати промпт через stdin (`stdio: ['pipe', …]`, `-p` без аргументу) і обмежити розмір логів
через `clip(logs, N)`, як для diff у writer.

**Acceptance criteria**
- [ ] Тест на `claudeArgs`: промпту немає в аргументах
- [ ] `failedLogs` повертає не більше N символів

#### [GH-M4] Покрити тестами критичні шляхи: HTTP на некоректних запитах, гейти `confirmed` у `api.ts`, Stop, ребейс з origin попереду

- **Type:** Tech debt
- **Priority:** Medium
- **Labels:** `audit`, `githor`, `tests`
- **Estimate:** M

**Problem** — 40 тестів добре покривають парсери та щасливі шляхи на справжніх git-репозиторіях, але не покривають
місця, де знайдено дефекти:
- `src/server/api.ts` не має тестів: не перевірено, що кожен деструктивний метод (`cleanBranches`, `deleteBranch`,
  `prAction` з `CONFIRMED_ACTIONS`, `commit` з push, `createPr`, `updatePr`, `pushRun`) відмовляє без
  `confirmed: true`. Це головний інваріант `CLAUDE.md`, і зараз він тримається на кожному методі окремо;
- `test/http.test.ts` не має некоректних запитів (GH-H1);
- немає тестів для `stop()` (GH-H2), таймауту агента (GH-H3) і ребейсу, коли origin попереду (GH-C2);
- немає тесту на `cleanBranches`, коли `why` змінився (GH-M1).

**Locations**
- `test/http.test.ts:23-48`
- `test/agents.test.ts:178-232`
- `src/server/api.ts:68-148` — без тестів

**Suggested fix** — додати табличний тест для `handlers()` з фейковими модулями: кожен метод з `confirmed` →
`needs_confirmation` без нього. Решту тестів додати разом з виправленнями відповідних карток.

**Acceptance criteria**
- [ ] Для кожного методу з `confirmed` у `Methods` є тест, що без нього нічого не виконується

---

## Low

#### [GH-L1] Windows: `.cmd`-програми (claudestrator, code) не запускаються без shell, `explorer` повертає 1 навіть після успіху

- **Type:** Bug
- **Priority:** Low
- **Labels:** `audit`, `githor`, `windows`
- **Estimate:** S

**Problem** — Код має гілки для `win32`, але:
- `findClaudestrator` знаходить `claudestrator.cmd` (`claudestrator.ts:21`), а Runner запускає його через `spawn`
  без `shell` (`exec.ts:41`). Після CVE-2024-27980 Node відмовляє (`EINVAL`) у такому запуску `.cmd`/`.bat`, тож
  інтеграція з Claudestrator на Windows не працює;
- `code` у Windows — це `code.cmd`: `spawn('code', …)` → `ENOENT` (`opener.ts:8-9`);
- `explorer <dir>` зазвичай повертає код 1 і після успіху, тож `Opener.open` кидає `open_failed`
  (`opener.ts:11,36`).

**Locations**
- `src/server/claudestrator.ts:21`, `src/server/opener.ts:8-12,35-36`, `src/server/exec.ts:41`

**Suggested fix** — на `win32` запускати `.cmd` через `cmd.exe /d /s /c` з екрануванням аргументів (або
`shell: true` і лише відомі аргументи). Для `explorer` не вважати код 1 помилкою. Або явно задокументувати, що
Windows не підтримується.

**Acceptance criteria**
- [ ] `openCommand`/Runner на `win32` мають тест на очікуваний спосіб запуску `.cmd`

#### [GH-L2] Pull requests: відкидати застарілу відповідь після швидкого перемикання вкладок

- **Type:** Bug
- **Priority:** Low
- **Labels:** `audit`, `githor`, `ui`
- **Estimate:** S

**Problem** — `load` для вкладки A ще чекає на `gh` (секунди), користувач перемикає на B, B відповідає першою, а
потім A перезаписує `data` (`ui/pulls.tsx:182-197`). Під заголовком «Drafts» з'являються PR вкладки «All open», і
агентів можна запустити з неправильного списку.

**Locations**
- `src/ui/pulls.tsx:182-197`

**Suggested fix** — лічильник запитів або `AbortController` в `load`, і `setData` лише для останнього запиту.

**Acceptance criteria**
- [ ] Відповідь на попередню вкладку не змінює `data`, якщо вкладка вже інша

#### [GH-L3] Не опитувати `runs` кожні 2 с у прихованій вкладці; обмежити кількість завершених запусків у пам'яті

- **Type:** Performance
- **Priority:** Low
- **Labels:** `audit`, `githor`, `ui`, `polling`
- **Estimate:** S

**Problem** — `Runs` опитує `runs` кожні 2 с завжди: коли вкладка прихована і коли запусків немає
(`ui/runs.tsx:76-94`). Поки є відкрита задача Claudestrator, кожен такий запит раз на 3 с запускає процес
`claudestrator tasks --json` (`agents.ts:335-337`), навіть якщо сторінку ніхто не бачить. Інші опитувачі
(`pulls.tsx:204`, `account.tsx:33`) враховують `visibilityState`, а цей ні.

**Locations**
- `src/ui/runs.tsx:83`, `src/server/agents.ts:332-346`

**Suggested fix** — опитувати лише у видимій вкладці й рідше, коли немає `running`/`awaiting-push`.

**Acceptance criteria**
- [ ] У прихованій вкладці запитів `runs` немає

#### [GH-L4] Не залишати токен сесії в історії браузера, stdout і argv

- **Type:** Security
- **Priority:** Low
- **Labels:** `audit`, `githor`, `token`
- **Estimate:** S

**Problem** — URL з `?token=` друкується в stdout (`cli.ts:107-108`), передається в argv `open`/`xdg-open`
(`cli.ts:110-111`, видно в `ps`) і потрапляє в історію браузера ще до `replaceState` (`ui/api.ts:6-11`; браузер
записує відвідування за початковою адресою). Токен живе, доки працює процес, тож ризик невеликий: людина або процес
на тій самій машині, що прочитає історію, отримає повний доступ до API (коміти, push після «confirmed», агенти).

**Locations**
- `src/cli.ts:107-111`, `src/ui/api.ts:4-11`

**Suggested fix** — передавати токен у фрагменті (`#token=…`): він не потрапляє в запити й у Referer, а сторінка
однаково читає його й прибирає. Друкувати URL лише з `--no-open` (або без токена).

**Acceptance criteria**
- [ ] Після старту з відкриттям браузера токен не виводиться в stdout і не входить у шлях чи query першого запиту

#### [GH-L5] Тримати worktree агентів у приватному каталозі користувача, а не в спільному `/tmp` на Linux

- **Type:** Security
- **Priority:** Low
- **Labels:** `audit`, `githor`, `agents`
- **Estimate:** S
- **Confidence:** low (стосується лише Linux з кількома користувачами)

**Problem** — Каталог worktree — `os.tmpdir()/githor-worktrees` (`agents.ts:254`). На Linux це спільний `/tmp`.
Інший локальний користувач може створити `githor-worktrees` заздалегідь, і тоді worktree, у яких githor комітить і
звідки пушить, лежать у чужому каталозі. Можна підмінити файли між роботою агента й `git add -A`
(`agents.ts:141`). На macOS `tmpdir` належить користувачеві.

**Locations**
- `src/server/agents.ts:252-255`

**Suggested fix** — `fs.mkdtemp` з правами `0700` у `$XDG_RUNTIME_DIR` / `$XDG_CACHE_HOME/githor` або перевіряти
власника й права `githor-worktrees` перед використанням.

**Acceptance criteria**
- [ ] Каталог worktree створюється з правами `0700`, а чужий каталог відкидається

#### [GH-L6] Прибрати дублікати й непотрібне: `ApiError` у `checkouts.ts`, чотири копії `obj`/`str`, `MODELS` і `FIX_CHECKS_SCENARIO` на сервері й на сторінці, невикористаний метод `openUrl`

- **Type:** Tech debt
- **Priority:** Low
- **Labels:** `audit`, `githor`, `architecture`
- **Estimate:** S

**Problem**
- `ApiError` — спільний тип помилки сервера, але оголошений у `checkouts.ts:9-16`. Його імпортують 8 модулів
  (`http`, `api`, `github`, `opener`, `agents`, `authoring`, `writer`, `claudestrator`), тож кожен залежить від
  модуля Checkouts.
- `obj`/`str` скопійовано в `api.ts:12`, `github.ts:42-43`, `claudestrator.ts:36-37`, `claude.ts:77`.
- Список моделей є і в `server/claude.ts:55-61`, і в `ui/prefs.ts:7-12`. `FIX_CHECKS_SCENARIO` є і в
  `agents.ts:18`, і в `ui/pulls.tsx:38`. Нова модель, додана в одному місці, мовчки відкидається в іншому
  (`checkOptions` або `prefs.model`).
- Метод `openUrl` (`api.ts:89`, `opener.ts:39-43`) сторінка не викликає: вона відкриває посилання сама
  (`ui/api.ts:39-42`). Це зайва поверхня API, яка запускає процес (YAGNI).
- `Agents` (353 рядки) поєднує чотири види запусків, worktree, push і опитування Claudestrator. Наступний вид
  агента краще додавати як окремий виконавець.

**Locations** — див. вище.

**Suggested fix** — перенести `ApiError` в `server/errors.ts`, а `obj`/`str` у `server/narrow.ts`. Константи
моделей і сценарію покласти в `shared/` як `as const` (дані без логіки). Видалити `openUrl` або почати
використовувати його.

**Acceptance criteria**
- [ ] `grep -r "const obj = " src/server` знаходить одне місце; `ApiError` не імпортується з `checkouts.js`
