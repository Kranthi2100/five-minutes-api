# five-minutes-api

Backend for Five Minutes, a daily learning magazine that your AI assistant writes for you. Node and Postgres, with two runtime dependencies: `pg` and Anthropic's official library.

## Run it locally

Needs Node 24 or newer. No database account needed: Postgres runs inside the process and saves to `.data/`.

    npm ci
    npm run dev

Then start `five-minutes-web`. `npm test` runs the tests, `npm run check` checks types.

## Use a hosted database

    cp .env.example .env     # then put your connection string in .env, leaving the password as [YOUR-PASSWORD]
    npm run connect          # asks for the password, tests it, creates the tables, then saves it to .env
    npm start

On Supabase, use the session pooler string (port 5432), download the certificate from Database settings, set `DATABASE_CA_FILE` to it, and leave the Data API off. A hosted database starts empty: it does not copy `.data/`.

Any standard Postgres works. To move to Amazon RDS, copy the data with `pg_dump` and `pg_restore`, change `DATABASE_URL`, and set `DATABASE_CA_FILE` to Amazon's certificate bundle.

## Put it online for free, for testing

`render.yaml` runs the app and API together on Render's free plan in Singapore, with the database on Supabase's free plan. In Render choose New > Blueprint, pick this repository, and fill in `DATABASE_URL` (the Supabase session pooler string with its password). If you forked the app, change `WEB_REPO` in `render.yaml`. Render creates `SETUP_CODE`: copy it from the service's Environment page to create your account.

Then open Supabase > Database settings, turn on Enforce SSL, and under Network Restrictions allow only the outgoing ranges on Render's Connect > Outbound tab. Other Render customers share those ranges, so this narrows access but the password still matters.

The free service sleeps after 15 minutes without visitors and takes about a minute to wake. Supabase pauses free projects after a week without activity and keeps no backups.

## Put it online

`npm run web` builds `five-minutes-web` into `public/`, and the server then serves the app and the API from one https address. `Dockerfile` runs on any container host. `fly.toml` is set up for Fly.io in Singapore:

    npm run connect                             # saves the Supabase password and creates the tables
    npm run web
    fly apps create <name>                      # put the same name in fly.toml, twice
    fly ips allocate-egress -a <name> -r sin    # a fixed outgoing address, only for this app
    grep '^DATABASE_URL=' .env | fly secrets import -a <name>
    fly secrets set SETUP_CODE=<long random code> -a <name>
    fly deploy --ha=false                       # one machine, because rate limits are kept in memory

Once it works, open Supabase > Database settings, allow only that outgoing address under Network Restrictions (IPv4 and IPv6), and turn on Enforce SSL. The database then refuses everyone else, even with the right password. Look at the data by signing in to the Supabase dashboard. From then on `npm run connect` is refused from your own computer unless you allow its address for a while.

Online, the first account can only be created with `SETUP_CODE`, and it becomes the owner. After that, people join only with an invite link the owner makes under Account, People and AI use. Set `ADMIN_USERNAME` to choose which existing account is the owner. Everyone gets a separate library.

## What it stores

A library has magazines, each with its own look, length, categories and schedule. Settings most people want everywhere (style, page turn, length, voice, text size, level, language) are stored once per person as their usual settings, and a magazine stores only the ones it changes. A magazine can also stop following them (`follow: false`) and keep its own copy. A topic can have its own voice, layout, level, language and extras; anything it leaves out follows its magazine. Magazines have issues, issues have lessons. Plans hold what a coming day should cover, and requests hold what the reader asked the AI for.

## The built-in AI

Set `ANTHROPIC_API_KEY` and the server writes issues and answers the chat itself, with Claude Haiku 5.5. Without the key, people connect their own AI as described below. Each person can choose either one under Studio, AI writer.

- Everyone gets $5 of AI in total, stored in `users.ai_credit` in millionths of a dollar. The server sets aside the highest possible price before each call and corrects it afterwards, so nobody can go over.
- The person who owns the key pays. With 20 people the most it can cost is $100. Set a monthly limit in the Claude Console as well.
- There is no scheduler. Issues that are due are written when their reader opens the app.
- The chat has five tools: `new_magazine` (a whole magazine with its topics and schedule), `plan_series` (a run of issues over the magazine's coming publishing days), `write_issue` (one issue now), `plan_day` and `change_magazine`. `ask_reader` asks one question with tappable answers and stops the turn, so the chat can fill in what it needs before making anything.
- The owner sees how much each person has used, how many messages were stopped and of what kind, never what they asked.
- Topics, goal, notes, feedback, chat messages and lesson titles are sent to Anthropic. Passwords and the key never reach the browser or the model.

### Safety checks

Nothing reaches the writing AI before it is checked. This holds for chat messages and for the topics, goals and notes an issue is written from.

1. **Word list** (`WORDS` in `src/safety.ts`): free and instant. It stops a message that asks for help to do something and names it, such as "how do I" + "build" + "pipe bomb". Single words are not stopped, so lessons on history, health and news still work. Edit the list there; `test/safety.test.ts` holds what must and must not match.
2. **AI check**: Claude Haiku 5.5 sorts everything else as ok, stop or care, in any language, with the last four messages for context. If the check fails, nothing is sent.
3. **Rules in the prompt** (`RULES`), in the chat and in issue writing.
4. **Second check** (`REPLY`): the same small model reads every chat answer and every new issue before it is shown or saved. What fails is not kept, and does not count against the reader. The server log notes only the kind.

A message that suggests someone may hurt themselves gets a kind answer and a helpline, and is never counted or shown to the owner. Three stopped chat messages in 24 hours pause the chat for that person. The `flags` table keeps the kind and time for 90 days, never the words, and the owner sees the counts under People and AI use.

No filter catches everything. The word list only knows English, and issues sent by a person's own AI are not checked. Before relying on it, run `npm run safety`: it sends sample messages to the real AI check and prints which ones it got wrong. It needs `ANTHROPIC_API_KEY` and costs well under a cent.

## Starter magazines

`POST /v1/starter` adds two magazines with a ready issue each, which need no AI: Good Habits (three tiny cards) and Five Minutes (how the app works). The app calls it once after sign-up. Calling it again adds only what is missing. Some other magazines in the list also come with ready issues when someone subscribes. The words are in `src/starter.ts`.

## How an AI connects

Any assistant that can make web requests works. The app creates a token, and the AI sends it as `Authorization: Bearer fm_...` to these routes, the only ones a token can open:

| Route | What it does |
| --- | --- |
| `GET /v1/agent/brief` | What is due today, each magazine's settings, requests, days with no plan, feedback, lessons already covered, and the formats to send |
| `POST /v1/agent/issues` | Adds one issue. A day can have several, and past dates work |
| `POST /v1/agent/plan` | Suggests lessons for a day the reader has not planned or skipped |
| `POST /v1/agent/requests/:id/done` | Answers a request |

An existing issue is never overwritten, and sending the same content for the same date twice keeps one copy. Issues stay drafts until the reader publishes them when a magazine has review switched on. Each topic can have its own days and time. Topics that arrive together make one issue. The AI can write the whole day in one run: an issue sent with a `slot` stays hidden until that time.

## Backups

Each person can download their library under Account and bring it back on any server. Restoring only adds what is missing. The file holds no password or token.

## Security

- Passwords are hashed with scrypt. Session ids and tokens are random, and only their SHA-256 hashes are stored.
- Tokens expire, can be revoked, and cannot read or change the account.
- Session cookies are HttpOnly and SameSite=Strict, and Secure on https. Changes must come from `APP_ORIGIN`.
- Every query is limited to the signed-in user, and tests cover access between users.
- Lessons are plain text, never HTML.
- Only the first account can be created unless `SIGNUPS=open`, and online it also needs `SETUP_CODE`. Invites work once, expire after 7 days, and only their hash is stored.
- Limit the database to your host's addresses and require TLS there. On Supabase both are under Database, Settings.
- Rate limits use the address the host reports in `CLIENT_IP_HEADER`, never one a visitor can invent.
- Database certificates are always verified, except on Fly's private network, where traffic is already encrypted.
- Packages are pinned, cannot run install scripts, and must be a week old before they are installed.

Rate limits are kept in memory, so run one copy of the server or move them to a shared store. There is no password reset yet.
