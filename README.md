# Mobile Development — Course Workspace

A single-course website for the Mobile Development course: labs, coursework, course project, command handbook, tools, setup, troubleshooting, resources and extra learning.

Built with [Astro](https://astro.build). It outputs a static site with very little JavaScript. **All content lives in `src/content/`, separate from the UI.** When you add a file there, the site builds a page for it with the same design as every other page of that type.

```bash
npm install
npm run dev       # http://localhost:4321
npm run build     # static site → dist/
npm run preview   # serve the built site
```

> On Windows, if `npm run` fails with `'"node"' is not recognized`, run Astro directly:
> `node node_modules/astro/bin/astro.mjs dev`

**Live site:** https://labverse-indol.vercel.app (`mobdev.vercel.app` is an older copy of the Mobile Development course).

**CI/CD:** a push to `main` deploys to production through Vercel's Git integration, and other branches and pull requests get their own preview links. GitHub Actions (`.github/workflows/ci.yml`) runs `npm test` and `npm run build` on every push and pull request.

---

## Project discussion

Staff open **Admin → Project discussion** to select a course, prepare the marking scheme, register group leaders and publish booking times. Students sign in at `/discussion-booking?module=mobile-development` and reserve an available slot with their leader ID and group number. Staff can open the submission item to import numbered groups and link submission evidence. The assistant can review submission notes, stored project scan summaries, sampled source from submitted ZIPs and source excerpts pasted by staff.

Use `LOCAL_DATABASE_URL` and `SESSION_SECRET` for local accounts, booking and marking. The app creates the required tables in the configured PostgreSQL database. Staff record audio on localhost or HTTPS, review the transcript and save marks per component.

| Optional server variable | Purpose |
| --- | --- |
| `DISCUSSION_STT_KEY` | Enables Groq Whisper Large V3 Turbo transcription, including English and Arabic. Without it, the app uses browser speech recognition when available. |
| `DISCUSSION_AI_KEY` | Enables suggested follow-ups, evidence checks, advisory marks and AI rubric drafts using Groq GPT-OSS 120B. |
| `DISCUSSION_STT_MODEL`, `DISCUSSION_STT_URL` | Override the transcription model or OpenAI-compatible endpoint. |
| `DISCUSSION_AI_MODEL`, `DISCUSSION_AI_URL` | Override the analysis model or OpenAI-compatible endpoint. |

Cloud transcription sends recording clips to the configured speech provider. Analysis sends the rubric, answers, marks and relevant evidence to the configured analysis provider. Keep both keys on the server and use approved provider data settings for student data.

## Google and Apple sign-in

`/login` shows **Continue with Google** and **Continue with Apple** for each provider whose variables are all set; without them the page works with email and password only. Set them on the server (Vercel → Settings → Environment Variables), never in the repository, and redeploy.

| Variable | Where it comes from |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | [Google Cloud console](https://console.cloud.google.com/apis/credentials) → OAuth client ID → Web application. Redirect URI: `https://<site>/api/auth/oauth/google/callback`. Publish the consent screen, or only listed test users can sign in. |
| `APPLE_CLIENT_ID` | [Apple developer account](https://developer.apple.com/account/resources/identifiers/list/serviceId) → a **Services ID** with Sign in with Apple. Domain: `<site>`; return URL: `https://<site>/api/auth/oauth/apple/callback`. |
| `APPLE_TEAM_ID` | Apple developer account → Membership. |
| `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | A key with Sign in with Apple: its ID, and the whole text of the downloaded `.p8` file (line breaks may be written as `\n`). |

Google also accepts `http://localhost:4321/api/auth/oauth/google/callback` for local work; Apple needs a public HTTPS address. Every domain the site is opened on must be registered with both.

Someone new gives their student ID after the provider confirms their email. Someone who already has an account types its password once to connect it: matching emails are not enough, because password sign-up does not prove who owns an email.

## Adding content

| I want to add…            | Create / edit                                   | Appears at                |
| ------------------------- | ----------------------------------------------- | ------------------------- |
| A lab                     | `src/content/labs/lab-06.md`                    | `/labs/lab-06`            |
| Coursework                | `src/content/coursework/cw-03.md`               | `/coursework/cw-03`       |
| The course project        | `src/content/project/course-project.md`         | `/project`                |
| A tool                    | `src/content/tools/<tool>.md`                   | `/tools/<tool>`           |
| A setup guide             | `src/content/setup/08-something.md`             | `/setup/08-something`     |
| Commands                  | `src/content/data/commands.yaml`                | `/commands`               |
| Troubleshooting entries   | `src/content/data/troubleshooting.yaml`         | `/troubleshooting`        |
| Resources                 | `src/content/data/resources.yaml`               | `/resources`              |
| Extra learning            | `src/content/data/extra.yaml`                   | `/extra`                  |
| Roadmap stages            | `src/content/data/roadmap.yaml`                 | Home → roadmap            |
| Setup checklist items     | `src/content/data/checklist.yaml`               | `/setup` checklist        |
| Course name, overview, nav| `src/site.config.ts`                            | Everywhere                |

Everything is indexed for search automatically (`/search-index.json`, built at build time).
Fields are validated by `src/content.config.ts`. If a required field is missing, the build names the file and the field.

### Lab template (copy this to add Lab 06)

```md
---
number: 6
title: Working With APIs
description: One-sentence summary shown on cards and in search.
difficulty: Intermediate          # Beginner | Intermediate | Advanced
estimatedTime: 3 hours
skills: [fetch, async/await, Loading states]
roadmapStage: data                # id from roadmap.yaml — links the lab into the roadmap
objectives:
  - Fetch JSON from a REST API
prerequisites:
  - Lab 05 completed
expectedResult:
  description: What the student should see.
  image: ./images/lab-06-result.png   # optional — shown inside a phone frame
  screen: ['Title line', 'Row 1', 'Row 2']  # optional mock screen if no image
troubleshooting:
  - problem: Network request failed
    cause: localhost points to the phone itself
    solution: Use your computer's LAN IP
    commands: ['ipconfig']
submission:
  - GitHub link
extraChallenge: Optional stretch task.
resources:
  - { label: MDN fetch, href: 'https://developer.mozilla.org/en-US/docs/Web/API/fetch' }
draft: false                      # true hides it from the site
---

## Step 1 — Title of the step
Markdown content, code and images…

## Step 2 — Another step

## Testing
```

### Visual labs (`.mdx`)

Lab 01 is written in MDX (`src/content/labs/lab-01.mdx`). It uses the lab components below, and you don't need to import them. When you write `<Part>` and `<Task>`, the page builds the session-plan bar, the progress ring, the sidebar tracker and the Done checkboxes (saved in the student's browser) from them.

| Component | What it shows |
| --- | --- |
| `<Part n="1" title="…" time="10 min" />` | Big numbered part banner |
| `<Task n="1.1" title="…" time="2 min">…</Task>` | Task card with a **Done** checkbox |
| `<Checkpoint>…</Checkpoint>` | Green "you should now see…" box |
| `<Terminal lines={['$ cmd', 'output', '# comment', '> highlight', '[qr]']} />` | Terminal with commands **and** output |
| `<Explain parts={[['npx', 'meaning'], …]} />` | Every part of a command, colour-coded |
| `<Cards items={[…]} />` · `compact` | Visual cards (`+ ` ✓ / `- ` ✕ points, logos, icons) |
| `<ToolGrid items={[['react-native', 'why']]} />` | Tool tiles with real logos |
| `<TeamCards />` · `<SplitBar items={[…]} />` · `<Timeline items={[…]} />` | Team, animated split bar, animated timeline |
| `<FileTree lines={['app/', '  index.tsx # note *']} />` | Folder tree (`*` highlight, `-` dim) |
| `<AppPhone markers />` · `<BeforeAfter … />` | Phone previews of the app |
| `<GitFlow steps={…} current={3} compact />` | Branch diagram with "you are here" |
| `<ClickPath steps={['Settings', '…']} />` | "Where to click" path |
| `<GhSignup />` `<GhNewRepo />` `<GhQuickSetup />` `<GhToken />` `<GcmDialog />` `<GhPullRequest stage="open" />` `<VsCode />` | Annotated screen mockups |

A numbered list written right after a mockup or `<AppPhone markers />` becomes its legend automatically. Item 1 explains marker ①, and so on.

### Interactive playgrounds (Lab 02)

Students edit real React Native code on the page and see it run in a phone. Exercises also check the answer automatically.

| Component | What it shows |
| --- | --- |
| `<Playground ex="e05-counter" />` | **Exercise**: editor + live phone + console + ✅/❌ checks, 💡 hint, 👁 solution (unlocks after the first Check). Passing every check ticks the surrounding `<Task>` |
| `<Playground ex="demo-use-state" demo />` | **Live demo**: editable, starts by itself when scrolled into view |
| `<AppWalkthrough ex="recipes" />` | A multi-page app: file tree + code + live phone. Clicking a file moves the phone to that page and the other way round |
| `<MockScreen title="Movies" tab={0} rows={[…]} />` | A static phone mockup of a screen students must build (`variant`: `list`, `detail`, `form`, `empty`) |

Each playground is one file in `src/playgrounds/<lab>/<id>.ts`:

```ts
import type { Playground } from '@/lib/playgrounds';

export default {
  title: 'Counter',
  goal: 'Add a **−** button…',            // `code`, **bold**, [links](…)
  hint: 'Use `Math.max(0, count - 1)`',
  files: { 'App.tsx': `…starter code with TODOs…` },
  solution: { 'App.tsx': `…` },
  checks: [
    { name: '+ adds 1', steps: [{ press: '+' }, { expectText: '1', exact: true }] },
  ],
} satisfies Playground;
```

Check steps act on the running app the way a student would: `press` (visible text or `testID`), `type` + `into` (placeholder or `testID`), `expectText` / `expectNoText` (`exact: true` = an element's whole text), `expectFocused`, `expectStyle` (computed CSS), `expectCode` (a regex over the code, with comments removed), and `wait` (ms). Every check starts from a fresh app. `npm test` verifies that every playground compiles and that each exercise has a solution and checks. A multi-file playground with an `app/` folder runs with Expo Router (`Stack`, `Tabs`, `Link`, `router`, `useLocalSearchParams`).

**How it runs:** `src/runner/` is bundled by `src/integrations/runner.mjs` (esbuild, on `astro dev` and `astro build`) into `public/runner/runtime.js`, which is git-ignored. The bundle contains React (development build, for readable errors), react-native-web and Sucrase. It runs in an `<iframe sandbox="allow-scripts">`, so student code can't touch the site. Code can import `react`, `react-native`, `expo-router` and its own files (`./x`, `@/x`).

### Markdown features

- **Numbered steps:** `## Step 3 — Title` is shown as a numbered step and listed in the sidebar.
- **Callouts:** `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`
- **Code blocks:** syntax highlighting, a copy button and a language label. Blocks longer than 3 lines get line numbers. `bash`, `sh` and `powershell` blocks are shown as terminal commands with a `$` prompt.
  - Filename header: ` ```tsx title="App.tsx" `
  - Highlight lines: ` ```tsx {3,5-7} `
  - Diff lines: add `// [!code ++]` or `// [!code --]` at the end of a line
- **OS tabs:** put `### Windows`, `### macOS` and `### Linux` headings one after another. The site turns them into tabs, selects the student's OS automatically and remembers their choice.
- **Tables** scroll sideways on phones.
- **Images:** place them next to the markdown file and reference them relatively. Astro optimises them.

### Tool logos

Put the image in `src/assets/tools/` and reference it from the tool's frontmatter: `logo: ../../assets/tools/react.svg`. Without a logo, the tool shows a text monogram (`monogram: AS`). Logos come from [devicon](https://devicon.dev) and each project's own site.

### Course info & teaching team

Edit `src/site.config.ts`: `course` (code, term, module leader), `team` (shown on the home page and in the footer) and `assessment` (the 60/40 split bar).

YAML tip: wrap a value in single quotes if it contains `: `, starts with `"`, or contains `{{`.

---

## Legacy attendance (`/attendance`)

- `/attendance` is the original standalone register. It is retained for its historical data, but it is deliberately separate from lab attendance and is not shown in the admin Attendance tab.
- Lab attendance is recorded from inside each lab and is described under Progress tracking below.
- **Needs:** a Supabase project with `supabase/attendance.sql` run once in its SQL Editor, plus three Vercel environment variables: `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (a secret key, never the publishable one) and `ADMIN_PASSWORD`. Redeploy after adding them. Until then, `/admin` shows a setup checklist. (An Upstash Redis store also works instead of Supabase.) The live site uses the table `attendance`; previews and local testing use `attendance_dev`. A daily Vercel cron calls `/api/attendance/status` so the free Supabase project doesn't pause.
- **Local dev:** with no database, an in-memory list is used. Put a throwaway `ADMIN_PASSWORD` in `.env.development.local` (git- and Vercel-ignored).
- **Code:** rules in `src/lib/attendance/core.ts` (unit-tested: `npm test`), Vercel/Astro glue in `src/lib/attendance/server.ts`, and endpoints in `src/pages/api/`. Only `/admin` and `/api/*` run on the server; everything else stays static.
- `GET /api/attendance/status` reports whether attendance is ready. It is read-only and never shows names.

## Progress tracking (`/admin/progress`)

- **Students:** the lab is locked initially. A student enters their full name and student ID at the start, and the server verifies and binds that identity to the browser before revealing the content. The name cannot later be changed for that ID, and the same browser cannot claim another ID. Every Check is saved with its score and code, along with Done ticks and the repository link. Saves wait in a queue while offline.
- **Admin:** open `/admin` with `ADMIN_PASSWORD`, choose any published lab, then choose one of its time-slot sessions. Use **Session insights →** for the detailed view. Before teaching, enter the current TA name and time-slot label, then press **Start session**. Each start creates an independent historical session; attendance, groups, attempts, tasks, reading time, submissions and CSV exports are all scoped to that session. Clicking a student shows every attempt and the exact submitted code. **Allow new device** clears only the ID's browser binding, preserving all progress and attendance.
- **Progress %:** exercises 70% (best score ÷ checks, averaged over the lab's exercises), Done ticks 20%, and repository 10%. Without a repository it's 75 / 25. New labs need no setup: exercises are the `<Playground ex="…" />` tags (not `demo`) inside each `<Task>`.
- **Database:** all session, attendance and progress records are persisted in PostgreSQL; there is no runtime in-memory fallback. In Vercel, connect a Neon database to all environments so it supplies `DATABASE_URL`, then redeploy. Production uses `progress_*` tables and previews use `progress_dev_*`. For local development, run `docker compose up -d postgres` and set `LOCAL_DATABASE_URL=postgresql://mobdev:mobdev@127.0.0.1:55432/mobdev` (already present in the git-ignored `.env.development.local`). Local tables use the `progress_dev_*` prefix. Tables and migrations are applied automatically on first use.
- **Student session gate:** outside an active time slot, a lab remains readable but its identity form and interactive controls are unavailable. Once the admin starts the session, the student enters full name, ID and group and can begin. Every progress and attendance API rechecks the active session server-side, so changing the browser UI cannot bypass the gate.
- **Open practice:** in `/admin` → **Sessions**, the **Open practice** switch lets students edit, run and check the selected lab's exercises with no session running and without signing in. Practice work is saved only in the student's browser. Nothing reaches the database, and check-in and repository submission stay locked, because every progress API still requires a live session. Starting a session works as normal while practice is on, and signed-in students are recorded as usual. The setting is stored per lab in `progress_lab_settings` (`progress_dev_lab_settings` outside production).
- **Per-session attendance:** every lab ends with a **Check in for Lab NN** card. It works only during the same active session the student joined. The server accepts it only from the browser already bound to that exact ID and unchanged name, after at least 5 active minutes and 3 viewed sections. Repeated submissions are idempotent, and device, student and network rate limits reduce spam. The old `/attendance` page still works independently and never contributes to these totals.
- **Reading:** a task counts as **read** when at least 40% of it stays on screen for 4 s. **Active time** counts only while the tab is visible and the student did something in the last minute. The **Seen** column shows `21/26 · 1h 42m`. In the drawer, read-but-not-ticked tasks are outlined and ticked ones are green. Reading never changes the progress %.
- **Code:** rules in `src/lib/progress/core.ts` (unit-tested: `npm test`), storage in `src/lib/progress/store.ts`, Astro glue in `src/lib/progress/server.ts`, endpoints in `src/pages/api/progress/` and `src/pages/api/admin/progress/`, and the student-side script in `src/scripts/progress.ts`.

## Content manager (`/admin/cms`)

The password-protected CMS lets the teaching team edit course information and the six shared YAML lists without changing source files by hand. Open `/admin/cms` (or **CMS →** on `/admin`), choose your teaching-team name, edit an item, then use **Review & save** to inspect the exact line diff before saving.

- On a laptop, saves go straight to `src/content/` and Astro refreshes the site automatically.
- On Vercel, saves are commits on `cms-drafts`. Use **Preview** to inspect the deployment, **Publish** to merge all drafts into `main`, or **Discard** to throw all unpublished changes away.
- Every save records the editor's name. If the same file changed after you opened it, the CMS refuses the stale save and tells you to reload.
- The current milestone edits **Course & team**, **Commands**, **Troubleshooting**, **Resources**, **Extra learning**, **Roadmap**, and **Setup checklist**. Page, lab, and exercise editors are planned next.

For the hosted CMS, add these Vercel environment variables and redeploy:

- `GITHUB_REPO=Youssef-Elbashary/mobdev`
- `GITHUB_TOKEN` — a fine-grained token limited to this repository, with **Contents** and **Pull requests** read/write and **Deployments** read permission
- Optional: `CMS_BASE` (defaults to `main`) and `CMS_DRAFTS` (defaults to `cms-drafts`)

## Project submissions (`/admin/project`)

The teaching team publishes submissions, such as the **project proposal**, and students hand in a PDF on the site.

- **Publish:** open `/admin/project` (or **Submissions →** on `/admin`). Enter a title, type, optional instructions and due date, and **optionally** attach a PDF (20 MB max, e.g. a brief or form). Leave **Accept student submissions** ticked to collect hand-ins. A due date must be in the future. **Close** / **Open** toggles hand-ins at any time, and **Delete** removes the item together with every hand-in and stored file.
- **Manage:** **Manage** (or the panel at the top of `/admin/project/<id>`) edits every setting of a published item:
  - title, type and instructions, and open/closed
  - **due date**: hand-ins after it are marked late
  - **cut-off**: optional; no hand-ins after it, and without one, late hand-ins are accepted until you close the item
  - **accepted file types**: PDF, Word `.docx`, PowerPoint `.pptx`, ZIP, PNG/JPG
  - **max file size**: 1–10 MB, with a 200-student storage estimate
  - **attached PDF**: replace or remove it

  Dates are entered in your local time. A changed due date or cut-off must be in the future, the cut-off can't be before the due date, and untouched dates are kept even if they've passed. Each list row shows whether its banner is live and, if not, why (past due, cut-off passed, ended). Opening a student page while signed in as admin doesn't hide the banner from you.
- **Announcement:** an open item published in the last 14 days and not yet past due shows a dismissible promo bar at the bottom of every page, plus a **NEW** badge on the Project nav link. Both clear for a student once they open its submit page. It also appears under **Submissions** on `/project`.
- **Students:** `/submit/<id>` shows the instructions, any attached PDF and a due-date countdown, plus a form for name, student ID, group and one file (the item's accepted types and size limit, 4 MB PDF by default) with an optional note. Every file's extension, MIME type and signature must agree, so a renamed file is rejected. There's one hand-in per student ID, and it can be replaced only from the browser that first handed it in, so nobody can overwrite another student's work. Hand-ins after the due time are accepted and marked **late** until the cut-off or until the item is closed.
- **Insights:** `/admin/project/<id>` shows totals, on-time vs late, storage used against the free 1 GB, per-group counts, a timeline, and every hand-in, auto-refreshing. Search by name, ID, group or note (the URL keeps `?q=`), and filter All / On time / Late. Open or delete single PDFs, or **Export CSV**.
- **Group feedback:** choose **Feedback** from any submission's insights page. `/admin/project/<id>/feedback` builds the current groups from that submission, lets staff approve an idea and write an autosaved note for every group, and keeps each note with its group when groups are renumbered. **Generate PDF report** exports the submission title, members, approved idea, feedback, the TA/staff member who wrote it, and the saved time in a BUE-branded report. Pending edits are saved before the PDF is generated.
- **Batch download:** **Download all (ZIP)**, or tick rows (select-all respects the current filter) and **Download selected**. The ZIP is built in your browser from the Blob URLs, so it uses no server time, and Chrome/Edge stream it straight to disk. It contains `G1/23CS0042 - Sara Ali.pdf`-style paths plus `index.csv`. PDFs that can't be fetched become `… - MISSING.txt` notes.
- **Find one student:** the **Find a submission** box on `/admin/project` searches every item at once. **In list →** opens that item's insights filtered to the student.
- **Storage:** [Vercel Blob](https://vercel.com/docs/vercel-blob), free on Hobby: 1 GB storage, 2,000 uploads and 10 GB transfer per month. If you exceed a limit, Blob is blocked for 30 days rather than billed. The public store `mobdev-project-files` (fra1) is connected to all environments via `BLOB_READ_WRITE_TOKEN`. Browsers upload straight to Blob through short-lived tokens, so files skip Vercel's 4.5 MB request limit. Production uses `project-files/` and previews use `project-files-dev/`. 200 hand-ins × 4 MB fit within the free 1 GB.
- **Metadata:** the progress PostgreSQL database (`project_files` + `project_entries` in production, `project_dev_*` elsewhere), created and migrated on first use.
- **Local dev:** with no Blob token, PDFs are saved to the git-ignored `.uploads/` folder and served by `/api/project/files/[name]`.
- **Safety:** admin routes need the admin login. Student uploads are rate-limited per IP and confined to that item's folder. Every PDF must be `application/pdf`, start with `%PDF-` and come from this project's own store, and rejected uploads are deleted. Hand-in PDF links are unguessable but public, and are only shown to admins.
- **Code:** rules in `src/lib/project-files/core.ts` (unit-tested: `npm test`), storage in `src/lib/project-files/server.ts`, endpoints in `src/pages/api/project/`, `src/pages/api/submissions/` and `src/pages/api/admin/project/`, the banner in `src/components/Announce.astro`, and the ZIP builder in `src/scripts/submissions-zip.ts`.

## Wireless Networks module (`/wireless`)

A public, no-login module with two tracks, **Lectures** and **Labs**, grouped by teaching week. Its contents are listed in `src/lib/wireless/module.ts`; add a lecture or lab there and it appears on `/wireless`.

- **Week 1 · Lecture 1** (`/wireless/lectures/lecture-01`): an interactive version of `WN_Lecture_1.pdf` (all 25 slides, in 24 sections) with calculators, simulations, mini-checks, a quick-check quiz, a formula sheet, a glossary of every abbreviation and a **Present** mode for the projector. Each section names its slide: **Slide N** opens the slide viewer and **Open PDF at p.N** opens the PDF at that page (`#page=N`). The PDF and the rendered slide images are in `public/wireless/lecture-01/`; the section → page map is in `src/lib/wireless/lecture1.ts`, and the widgets are in `src/scripts/wireless-lecture.ts`. Progress is saved only in the browser under `buenova:wireless-lecture-01`.
- **Week 6 · Lab, Sheet 3** (`/wireless/labs/sheet-3`): antennas and free-space propagation. It covers all ten worksheet questions with checked numerical answers and step-by-step reveals, plus 21 formulas, conversion rules, a unit converter and a live Friis link-budget calculator. Completion is stored only in the browser under `buenova:wireless-sheet3`. The teaching content is in `src/lib/wireless/sheet3.ts`. Old `/wireless#q3` links forward to the lab.
- The pure calculation helpers are in `src/lib/wireless/core.ts` (tests in `tests/wireless-session.test.ts`). Nothing needs an account, TA session, attendance record or database connection.

## BUENOVA platform (modules, builder, accounts)

The site is **BUENOVA**, an interactive courses platform. The Mobile Development course is its built-in module, and further modules are built in the browser.

- **Choose a module first:** `/` asks for your year, then your specialization (only from **Year 3 · Semester 2** on; before that students are "General"), then the optional modules you chose. It then shows your modules for the **active semester**, with the rest under "other semesters". The nav and footer show a module's sections only once you're inside it. `/modules` searches every module, grouped by year, with year, semester and specialization filters.
- **Enrolment:** Mobile Development is an optional module anyone may add. Every builder module is **invitation-only**: its pages and labs open for staff and for students enrolled through an invitation or by the module team (`/admin/team/<module>`).
- **Accounts (`/login`):** doctors, TAs and the super admin sign in with email and password. Students may sign in (their name and ID then fill each lab's sign-in) or keep typing their name and ID. Sign in with your BUE email or just the username (`ali.motawea`). The shared `ADMIN_PASSWORD` login is **off**; set `ADMIN_PASSWORD_LOGIN=on` only for emergency access. `ADMIN_PASSWORD` (or `SESSION_SECRET`) is still needed to sign account sessions. Everyone has a profile at `/account` (name, password, studies, their modules).
- **Roles & permissions (`/admin/accounts`):**
  - **Platform roles:** super admin, doctor, TA, student. `ali.motawea@bue.edu.eg` is the super admin.
  - **Module roles:** leader, admin, TA, held per module.
  - The super admin edits the permission matrix (who builds, sets assessment, invites, runs sessions, views progress…).
  - The Mobile Development team in `site.yaml` is seeded as that module's staff, with Dr. Amira as leader. With `STAFF_INITIAL_PASSWORD` set, each member gets an account with that password on first run (they should change it from their profile); without it they get an invitation link instead.
- **Invitations:** super admins and module leaders invite by email. Each invitation is a single-use link that expires in 14 days, at `/invite/<token>`. Accepting creates or links the account and adds the module role or enrolment. Emails go out through Resend when `RESEND_API_KEY` and `MAIL_FROM` are set; otherwise share the link (copy, or "open in email app").
- **Module leader:** sets the module's assessment (`/admin/assessment/<module>`, weights add up to 100%) and manages its people.
- **Semesters:** `/admin/accounts` → Platform settings switches the **active semester** and where specializations start. Each module node has its semester, years, specializations and category.
- **Node builder (`/admin/builder`):** an n8n-style canvas.
  - A **module canvas** orders the module's labs and week labels.
  - A **lab canvas** chains Part · Task · Text · Callout · Checkpoint · Code · Terminal · graded **Exercise** (live React Native editor; checks like `+ adds 1 :: press +; expect exact 1`) · Repo link · Check-in.
  - Published labs (`/m/<module>/<lab>`) use the same session gate, Done ticks, graded exercises, repo submission, check-in, attendance and admin dashboards as the course labs (their tracking id is `<module>--<lab>`).
- **Storage:** the progress PostgreSQL database (`platform_*` and `accounts_*` in production, `*_dev_*` elsewhere), created on first use. Account sessions are signed with `SESSION_SECRET` (or derived from `ADMIN_PASSWORD`). Revoked accounts are signed out on their next admin request (`src/middleware.ts`).
- **Code:** `src/lib/platform/` (flows, compiler, storage), `src/lib/accounts/` (accounts, permissions, invites, mail), `src/scripts/builder/canvas.ts`, tests in `tests/platform.test.ts` and `tests/accounts.test.ts`.

## Project structure

```text
src/
├── content/             ← ALL course content (edit here)
├── content.config.ts    ← content schemas
├── site.config.ts       ← course name, overview text, navigation
├── pages/               ← one template per content type ([id].astro)
├── components/          ← reusable UI (Device, CmdLine, ProblemList, Rubric, Toc…)
├── playgrounds/         ← live-code exercises & demos, one .ts file each (Lab 02+)
├── runner/              ← the sandboxed in-browser React Native runtime for playgrounds
├── layouts/Base.astro   ← nav, footer, search palette, theme
├── scripts/             ← app.ts (global behaviour) + search.ts (⌘K palette)
├── styles/global.css    ← design system tokens + components
└── plugins/             ← markdown extensions (callouts, step headings)
```

## Design system

Tokens are at the top of `src/styles/global.css`:

- **Color:** graphite and a "volt" lime accent (`--accent`) in dark mode; warm paper and ink in light mode. Both themes are defined as tokens, so every component supports both.
- **Type:** Bricolage Grotesque (display), Geist (body), Geist Mono (code, labels, technical values).
- **Motion:** only `transform` and `opacity` are animated. Page changes use view transitions. Everything respects `prefers-reduced-motion`.
- **Components:** `.btn`, `.chip`, `.badge`, `.kbd`, `.input`, `.panel`, `.callout`, `.row`, `.acc` (accordion), `.code-frame`, `.cmd-line`, `.empty`.

## Keyboard

- `Ctrl K` / `⌘ K`: open search anywhere
- `/`: open search. On the Command Handbook and Troubleshooting pages it focuses that page's filter instead.
- `↑` `↓` `↵` `Esc`: move through, open and close search results
