# githor: план

Статус (2026-12-11): фази 1–4 зроблені (githor самостійно; сторінки плагінів у claudestrator; githor як плагін, перевірено в preview дашборду; коміти, PR і ребейс з AI). Далі — фаза 5 за потреби.

## 1. Мета

git з AI-агентами для того, хто працює з десятками репозиторіїв одночасно. Дві вкладки:

- **Checkouts**: усі робочі репо в теці (гілка, ↑/↓, `[gone]`, зміни), розгорнутий рядок показує гілки репо.
  Дії: *Fetch all*, *Update main*, *Clean merged branches*, *Refresh*; на репо *Update*, *Finder*, *Terminal*;
  на гілку *Copy name*, *Checkout*, *Delete…*.
- **Pull requests**: пошук GitHub за роллю (Assigned to me, Review requested, Created by me, All open, Drafts) з
  лічильниками; фільтри (репо, checks, автор, мітки, чернетки, конфлікти); рядок: репо, PR, автор, review, checks,
  оновлено; меню *Agents* і посилання.
  Агенти: *Start review* (сценарій Claudestrator), *Fix failed checks*, *Resolve merge conflict and push*.
  Без агентів: *Checkout locally*, *Update branch*, *Re-run failed checks*, *Ready for review*, *Copy link*.

Працює сам по собі і як плагін Claudestrator, з тими самими сервером і сторінкою.

## 2. Ухвалені рішення

| Питання | Рішення |
|---|---|
| Самостійна форма | CLI + локальний веб-UI: `githor` піднімає сервер на 127.0.0.1 з токеном сесії і відкриває сторінку |
| Інтеграція | Загальний механізм **сторінок плагінів** у Claudestrator: маніфест оголошує сторінки й бекенд, дашборд показує вкладку в iframe, бекенд іде як sidecar |
| Start review | Через рушій Claudestrator (`claudestrator start <url> --scenario <id> --once --json`): вибір із сценаріїв, що беруть PR (ccpr-review-fix теж). Без Claudestrator: ccpr або Claude Code напряму |
| Форджі | Спершу GitHub (`gh`, GraphQL search); GitLab і Bitbucket пізніше за тим самим інтерфейсом |

Код devio лише як орієнтир для UX; githor пишеться з нуля (devio належить робочій організації).

## 3. Агенти: де що виконується

| Дія | З Claudestrator | Без нього |
|---|---|---|
| Start review | `claudestrator start <url> --scenario <обраний> --once`: звичайна задача з транскриптом, раундами і підтвердженням push | ccpr (`ccpr.mjs <url>`), якщо знайдено; інакше Claude Code лише читає diff і показує звіт |
| Fix failed checks | Сценарій `githor-fix-checks` з `library.yaml` githor: читач checks (`verdict`, кожна червона перевірка = blocker) + фіксер у Loop; рушій комітить і пушить після підтвердження (`pr.push: confirm`) | Робочий worktree githor + Claude Code; githor комітить і пушить після підтвердження на сторінці |
| Resolve merge conflict | githor сам: worktree на голові PR, `git merge origin/<base>`, Claude Code розв'язує маркери конфлікту, githor перевіряє, що маркерів немає, комітить і пушить після підтвердження | те саме |

Чому конфлікт не через рушій: в агентів Claudestrator немає `git merge`/`commit` («Claudestrator owns git»), а
merge бази в PR потребував би нової можливості рушія. Можна додати пізніше (фаза 5), githor тоді перемкнеться.

Модель і effort у меню *Agents* діють на запуски Claude Code самим githor; задачі Claudestrator беруть їх зі сценарію.

## 4. Контракт сторінок плагінів у Claudestrator

Плагін githor (`library.yaml` у корені репо):

```yaml
plugin:
  name: githor
  requires: [plugin, plugin-pages, loop-until, pr-fix]
  backend: { script: dist/src/cli.js, args: [serve, --embed] }   # скрипт у теці плагіна, запускає Node редактора
  pages:
    - { id: pulls, title: Pull requests, icon: pr }
    - { id: checkouts, title: Checkouts, icon: branch }
agents: { checks-reader: … }
scenarios: { githor-fix-checks: … }   # loop: [developer, checks-reader], pr.push: confirm
```

- `serve --embed` друкує в stdout один рядок JSON `{ "port": n, "token": "…" }` і живе, доки відкритий stdin
  (хост закрив stdin = зупинка). Хост передає `CLAUDESTRATOR_WORKSPACE` (корінь githor, якщо не задано `GITHOR_ROOT`)
  і `CLAUDESTRATOR_CLI` (launcher, коли встановлений). Один бекенд на плагін; впалий стартує знову з наступною сторінкою.
- Дашборд додає пункти в бічну панель (під Plugins), вкладка = `<iframe src="http://127.0.0.1:<port>/?token=…&embed=1&page=pulls">`
  з `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"`.
- Повідомлення iframe ↔ дашборд (`postMessage`; дашборд слухає лише свій фрейм з його origin):
  хост → сторінка `{ type: 'claudestrator:theme', kind, tokens }` (значення `--cs-*` без префікса; githor мапить їх на
  `--gh-*` у `src/shared/theme.ts`, приймає лише кольори); сторінка → хост `claudestrator:ready` (тема ще раз),
  `{ type: 'claudestrator:open-url', url }` (лише http(s)), `{ type: 'claudestrator:open-task', taskId }`.
- Безпека: бекенд виконує код з теки плагіна, тож Claudestrator запускає його лише після дозволу: картка
  «Allow and open» і ще модальний діалог редактора. Дозвіл зберігається в `~/.claudestrator/plugin-backends.json`
  для файлу плагіна і рівно цього скрипта з аргументами: змінився — питає знову.
- `claudestrator scenarios --json` віддає `takesPr`, githor показує для рев'ю лише такі сценарії.
- Телефон (Telegram Mini App) сторінок плагінів не показує.

## 5. Фази

### Фаза 1. githor самостійно (цей репо) — зроблено

1. Каркас: `package.json`, tsconfig сервера й сторінки, esbuild, eslint, `node:test`. Гейти з `CLAUDE.md`.
2. Сервер: `exec.ts` (Runner, таймаути, обмеження паралельності, черга запису на репо), `http.ts` (127.0.0.1, токен,
   статика, `POST /api/<method>`, SSE `/api/events` для логів запусків), `cli.ts`.
3. Checkouts: пошук репо в теці (глибина 1, `.git` тека або файл), стан одним `status --porcelain=v2 --branch`, гілки
   одним `for-each-ref`; дії з розділу 1, підтвердження для видалення і чистки.
4. Pull requests: один GraphQL-запит на лічильники всіх вкладок і вузли обраної (checks rollup, mergeable,
   reviewDecision, мітки, чернетка); власники = організації з `origin` репо в теці. Фільтри на сторінці.
5. Агенти: міст до `claudestrator` (пошук: `CLAUDESTRATOR_CLI`, `PATH`, `~/.local/bin`), список сценаріїв, що беруть PR,
   запуск; власний раннер Claude Code для конфлікту і fallback; панель запусків з живим логом.
6. Сторінка: Preact, дві вкладки, таблиці з розгортанням, меню *Agents*, діалоги підтвердження, клавіатура
   (`/` пошук, `r` оновити), тема з токенів `--gh-*`.

### Фаза 2. Сторінки плагінів у Claudestrator (репо claudestrator) — зроблено

`core`: `pages`/`backend` у маніфесті (`protocol.ts`, `plugin.ts`), можливість `plugin-pages`; керування sidecar
(старт за потреби, зупинка, перезапуск при падінні), дозвіл на запуск. `core/page`: пункти навігації і вкладка
iframe, обмін темою. Хости: VS Code, JetBrains, desktop (CSP `frame-src http://127.0.0.1:*`). Не зроблено: VS Code Remote (бекенд на віддаленій машині потребує `asExternalUri`/`portMapping`).

### Фаза 3. githor як плагін — зроблено

`library.yaml` з `pages`/`backend` і сценарієм `githor-fix-checks`; вбудований режим сторінки (без власної шапки,
тема від хоста, `open-task`).

### Фаза 4. Більше git з AI — зроблено

1. Тексти пише разовий виклик Claude Code без інструментів, налаштувань і MCP (`src/server/writer.ts`): відповідь
   за JSON-схемою (`structured_output`), diff обрізано до 80 000 символів. Модель і зусилля обирає сторінка.
2. *Commit…* у брудного репо: вибір файлів (`git commit -F - -- <шляхи>`: решта staged лишається staged),
   повідомлення вручну або з AI у стилі останніх комітів репо, за бажанням — push (ніколи не примусовий, `-u`,
   якщо гілка ще без upstream).
3. *Pull request…* у гілки (GitHub): чернетка з комітами відносно бази, шаблоном PR репо, перевіркою, чи гілка
   вже на origin, і чи PR уже відкритий; заголовок і опис — вручну або з AI; створення лише з підтвердженням
   (`gh pr create`, draft за бажанням).
4. *Write description…* в меню агентів PR: новий заголовок і опис з diff, поточні видно поруч; заміна — лише з
   підтвердженням (`gh pr edit --body-file -`).
5. *Rebase…* у гілки: на `origin/<default>` у власному worktree поза репо (Claude Code не пише під `.git`),
   `GIT_EDITOR=true`, конфлікти — коміт за комітом через Claude Code; потім локальна гілка переводиться
   (`reset --keep`, якщо вона поточна й чиста, інакше `update-ref new old`); на origin її замінює лише
   підтверджений `--force-with-lease` до того стану, який githor бачив.

### Після фази 4

- У Claudestrator сторінки плагіна стоять окремим пунктом бічного меню після задач (`plugin.menu`): githor — *Git*
  з *Pull requests* і *Checkouts*, згортається; у згорнутій панелі видно іконки сторінок.
- Акаунт GitHub, від якого діє `gh`, видно біля заголовка кожної сторінки; перемикання — повною командою
  `gh auth switch --hostname <host> --user <login>` (не аліасами), зміну в терміналі githor бачить за секунди
  (`gh auth status` перечитується лише після зміни `hosts.yml`).

### Фаза 5. За потреби

GitLab/Bitbucket; merge бази в PR як можливість рушія Claudestrator; фільтр *Team* (команди GitHub).

## 6. Відкриті питання

1. Чи пушити розв'язаний конфлікт одразу після підтвердження, чи лише локальний коміт у worktree з кнопкою *Push*?
   Зараз: підтвердження показує diff розв'язання, потім push.
2. Чи показувати сторінки githor у Claudestrator для кожного проєкту, чи лише коли плагін увімкнено в проєкті?
   Зараз: як і агенти плагіна, за списком `libraries:`.
