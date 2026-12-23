# AI Interview Intelligence & Assessment Platform

An adaptive AI interview practice platform. A candidate uploads a resume, the
system extracts a structured candidate profile from it, and then conducts a live
interview in which **every question is generated at runtime** from the resume,
the conversation so far, and what the candidate has actually demonstrated. It is
not a question bank.

The interview runs the same intelligence pipeline in all three formats — text,
voice, and video. Only how the answer reaches the pipeline differs.

## The interview loop

Each turn runs the same cycle. Every stage is a separate component with its own
responsibility, and none of them decides another's job:

```
resume → candidate profile → opening question
   ↓
candidate answer
   ↓
Answer Intelligence   analyse the answer against the question and the profile
   ↓
Evaluation Engine     turn that analysis into evidence-based, confidence-weighted signals
   ↓
Knowledge State       accumulate what the candidate has demonstrated, and which
                      resume claims are now supported / unsupported / uncertain
   ↓
Interviewer Brain     decide the next action — DEEPEN, CLARIFY, CHALLENGE,
                      INVESTIGATE_CLAIM, CHANGE_TOPIC, raise/lower difficulty, …
   ↓
Question Engine       phrase exactly that decision as one natural question
   ↓
next question  →  (repeat)
```

`InterviewTurnService` (`backend/app/services/interview/turn_service.py`)
coordinates these and persists every turn, so an interview can be reconstructed
from the database alone. The service owns no interview reasoning of its own.

## Major components

| Area | Location | What it does |
| --- | --- | --- |
| Resume intelligence | `backend/app/ai/resume_intelligence/` | PDF text extraction, then a structured Gemini pass producing identity, education, skills, technologies, experience, projects, certifications, achievements, and **verifiable claims** |
| Answer intelligence | `backend/app/ai/answer_intelligence/` | Structured analysis of one answer: correctness, demonstrated/missing/incorrect concepts, reasoning quality, depth, unsupported claims |
| Evaluation engine | `backend/app/ai/evaluation_engine/` | Deterministic mapping of that analysis into evaluation signals plus an explicit confidence, treating missing evidence as uncertainty rather than as proof of ignorance |
| Knowledge State | `backend/app/ai/knowledge_intelligence/` | The accumulated per-concept picture of the candidate, and the verification status of each resume claim |
| Interviewer Brain | `backend/app/ai/interviewer_brain/` | Chooses the next interview action and target concept from the evidence, and tracks conversation state, explored concepts, and pending claims |
| Question engine | `backend/app/ai/question_engine/` | Turns a decision into one grounded question at the required difficulty; never invents candidate experience. `experience.py` estimates years of work from the resume (overlapping jobs once): it suggests the starting level (0–2 years easy, 2–5 medium, over 5 hard), tells the prompt how senior the candidate is, and keeps 0–2 years at medium or below unless the candidate chose hard |
| Final assessment | `backend/app/ai/assessment/` | Scores are computed **deterministically** from the accumulated evaluation evidence; the LLM only phrases strengths, weaknesses, and the summary, with a deterministic fallback |
| ATS scoring | `backend/app/ai/ats/` | Fully deterministic resume scoring — readiness mode, or match against a job description. Makes no LLM call at all |
| World knowledge | `backend/app/ai/world_knowledge/` | Chunking, local hash embeddings, and ranked retrieval. The pipeline accepts retrieved knowledge on every turn; no route currently supplies any |
| Voice / video | `backend/app/ai/voice/`, `backend/app/api/v1/interviews.py` | Gemini speech-to-text and text-to-speech. Voice and video answers are transcribed and then run through the identical turn pipeline |
| Avatar | `frontend/src/components/avatar/`, `frontend/src/hooks/useAvatar.ts` | A stylised SVG interviewer driven purely by interview state, with mouth movement from the live amplitude of the question audio. No 3D asset, no avatar service, no paid API |
| ML foundation | `backend/app/ml/`, `ai-lab/` | Offline only — see below |

## Architecture

- **Backend**: FastAPI, SQLAlchemy 2, Alembic, PostgreSQL (Supabase).
- **Frontend**: Next.js (App Router) and TypeScript.
- **Auth**: Supabase Auth (GoTrue) over REST. The backend never sees a password
  beyond forwarding one signup/login request, never issues or parses a JWT
  itself, and verifies every bearer token with Supabase.
- **Storage**: original resume PDFs go to a **private** Supabase Storage bucket
  under a server-generated `{candidate_id}/{resume_id}.pdf` path — never a
  client-supplied filename.
- **Ownership**: every candidate row records its owner. Resumes, interviews,
  turns, and assessments are reached only through their candidate, and a
  resource owned by someone else answers `404`, not `403`, so an id belonging to
  another user is indistinguishable from one that does not exist. Postgres RLS
  policies (migration `0006`) enforce the same rule as defence in depth.

## Local setup

### Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env   # then fill it in
alembic upgrade head
uvicorn app.main:app --reload
```

The API logs the **names** of any missing required settings at startup (never
their values). Each required setting below is needed for a specific step; the
rows marked optional have working defaults:

| Setting | Needed for |
| --- | --- |
| `DATABASE_URL` | everything that persists — candidates, resumes, interviews |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | signup, login, and bearer-token verification |
| `SUPABASE_SERVICE_ROLE_KEY` | writing the uploaded PDF to the private bucket. Resume upload answers `503` until it is set |
| `GEMINI_API_KEY` | resume extraction, question generation, answer analysis, voice |
| `GEMINI_MODEL` | must name a model your key can currently reach — a retired model name answers every request with `404` |
| `GEMINI_STT_MODEL` | optional. The speech-to-text model for voice and video answers; defaults to `gemini-3.5-transcribe` (Google's dedicated transcription model, called through the Interactions API) when unset or blank. Independent of `GEMINI_MODEL`, which every other LLM call keeps using |
| `GEMINI_TTS_MODEL` | optional. The text-to-speech (audio-output) model for spoken questions; defaults to `gemini-2.5-flash-preview-tts` when unset or blank |
| `APP_ENV` | optional. `development` or `test` serves the interactive API docs at `/docs`, `/redoc` and `/openapi.json`. Any other value, or none, counts as production, and those three routes answer `404` |

Speech-to-text and text-to-speech are configured and built independently. A route
answers `503` only when a provider *it needs* is misconfigured (no `GEMINI_API_KEY`,
unknown `VOICE_PROVIDER`): video answers need speech-to-text only, question audio
needs text-to-speech only, and a voice answer needs speech-to-text — if
text-to-speech is unavailable, the answer is still processed and the next question
comes back as text only.

`CORS_ALLOW_ORIGINS` must be set explicitly in any deployment; the default only
covers local frontend development. Never commit a filled-in `.env`.

### Behind a reverse proxy (Render)

The login and signup rate limiter identifies a visitor by IP address. Behind a
proxy the socket address is the proxy's, so every visitor would share one limit;
and the leftmost `X-Forwarded-For` entry is whatever the visitor sent, so trusting
it would let anyone reset their limit with a faked header. (Render's Python
runtime sets `FORWARDED_ALLOW_IPS=*`, which makes uvicorn do exactly that.)

Login attempts are therefore limited per visitor *and* account (10 per 5 minutes),
per account from any visitor (30 per 15 minutes) and per visitor across accounts (50
per 5 minutes). The first two never let two people share a limit, even if the visitor
key is a proxy's address, and a faked `X-Forwarded-For` does not reset them. The
third, and the per-visitor signup limit, need a visitor key that is really the
visitor's: when a request arrives through a proxy the API was not told about
(`TRUSTED_PROXY_HOPS=0` with an `X-Forwarded-For` header), the per-visitor login limit
is skipped and signups are limited per visitor and address instead. On Render, startup
warns while `TRUSTED_PROXY_HOPS` is 0.

`TRUSTED_PROXY_HOPS` tells the API how many proxies append to `X-Forwarded-For`;
it keys on the entry that many places from the right. Render does not document
its header layout, so set it from evidence:

1. Deploy with `TRUSTED_PROXY_HOPS=1` and `CLIENT_IP_DIAGNOSTICS=true`.
2. Open `https://<your-api>/api/v1/health/client` in a browser. `limiter_key`
   must be your own public IP address.
3. Run `curl -H "X-Forwarded-For: 1.2.3.4" https://<your-api>/api/v1/health/client`.
   `limiter_key` must still be your real address, not `1.2.3.4`.
4. If `limiter_key` is instead a Render or Cloudflare address, increase
   `TRUSTED_PROXY_HOPS` by one and repeat.
5. Set `CLIENT_IP_DIAGNOSTICS=false` (or remove it) and redeploy.

### Usage limits

Limits are counted in the `usage_counters` table (migration 0009), so they survive
restarts and hold across server processes. Each count is one atomic
`INSERT ... ON CONFLICT DO UPDATE ... WHERE count < limit`, so simultaneous
requests cannot both take the last unit.

| Setting | Default | Meaning |
| --- | --- | --- |
| `AI_FEATURES_ENABLED` | `true` | `false` pauses every Gemini feature (uploads, interviews, voice, summaries). Past results and the public sample keep working. |
| `USAGE_LIMITS_ENABLED` | `true` | `false` turns off the daily counters (not the switch above or the answer cap). |
| `DAILY_INTERVIEWS_PER_USER` | `3` | New interviews per user per UTC day. |
| `DAILY_UPLOADS_PER_USER` | `5` | Resume uploads per user per UTC day. |
| `DAILY_PROFILES_PER_USER` | `5` | Profiles a client sends itself, per user per UTC day: `POST /resumes`, or an interview started with an inline profile. The app's own pages never do this. |
| `DAILY_CANDIDATES_PER_USER` | `5` | Candidates created with `POST /candidates`, per user per UTC day. |
| `MAX_ANSWERS_PER_INTERVIEW` | `10` | Answers one interview accepts. The last one finishes the interview and creates its assessment; no further question is generated. The page offers to finish after 5. |
| `DAILY_GEMINI_CALLS` | `400` | Gemini requests per day across all users, every attempt and retry counted. The day ends at midnight Pacific time, when Google resets its quota. At 80% no new upload or interview starts, so interviews in progress can finish. |
| `GEMINI_CALLS_PER_MINUTE` | `12` | Gemini requests in any 60 seconds, across all users. Bursts go straight through while there is room (one answer makes three calls). A request that finds the last minute full waits up to 20 seconds for room; the browser then retries by itself and shows "Lots of people are interviewing right now". |

A refused request gets `429` (a limit) or `503` (AI paused, or the counter could not
be read) with `{"detail", "code", "reset_at"}`; `reset_at` is a UTC instant that the
frontend shows in the visitor's local time. If the counter cannot be read, the Gemini
call is refused rather than run unmetered. A count is handed back only when the
failure was on our side (storage, database, Gemini unreachable); an unreadable PDF,
or one Gemini refuses on content grounds, stays counted. Deleting data never hands
counts back. Daily counter rows are deleted after 7 days, per-second rows after a
minute.

Input sizes are limited too (`backend/app/core/input_limits.py`): an answer is at most
8,000 characters, an interview objective 300, a candidate name 200 and an email 254. A
profile sent by a client has a limit for each text field and list, and 100 KB in total.
A value over its limit gets `422` with `{"detail", "code": "input_limit"}`, where the
detail names the field and the limit. Request bodies are capped at 256 KB, or the file
limit plus 1 MB for the upload routes; a larger body gets `413` before it is read in full.
A resume PDF may have at most 15 pages and 60,000 characters of text. A longer one gets
`413` with `"code": "resume_too_long"` before any text goes to Gemini, and it still counts
as an upload.

### Deleting a resume and its data

`GET /api/v1/resumes` lists the signed-in user's resumes, and the dashboard's "Your
resumes" section deletes one through `DELETE /api/v1/resumes/{id}` after a
confirmation that says how many interviews go with it. Only the owner can delete; any
other resume id answers 404, like one that does not exist.

The stored PDF is deleted first. If Storage cannot confirm that (a PDF that is already
gone counts as deleted), nothing else is deleted and the request can be repeated. Then,
in one transaction: the assessments, turns and interviews that used the resume (their
foreign key is `ON DELETE SET NULL`, so they are deleted explicitly), the resume's
claims, the resume, and the candidate record (name and email) if no other resume or
interview still uses it.

Personal data that remains after a deletion:

- The sign-in account in Supabase Auth (email and password hash). There is no
  account deletion yet; that has to be done in the Supabase dashboard.
- Other resumes, and their interviews, until each is deleted.
- The candidate record, when another resume or interview of the same candidate still
  uses it.
- Usage counters: the user id with daily counts, kept up to 7 days. Deleting does
  not hand counts back.
- Server logs (Render): request lines with resume and interview ids, visitor IP
  addresses, and warnings naming storage paths (`<candidate id>/<resume id>.pdf`).
- What was sent to Google Gemini (resume text, answers). Under Google's terms for the
  unpaid tier, Google may keep and use it to improve its products; it cannot be
  deleted from here.
- Database backups, if the Supabase plan has them, until they expire.
- Any offline ML export already made from an interview whose candidate consented.

### Frontend

```powershell
cd frontend
npm install
copy .env.example .env.local   # NEXT_PUBLIC_API_URL, default http://localhost:8000/api/v1
                               # NEXT_PUBLIC_SIGNUPS_OPEN, default false (invite only)
npm run dev
```

The frontend runs on port 3000 and the API on port 8000.

Accounts are invite only unless `NEXT_PUBLIC_SIGNUPS_OPEN=true` is set when the
frontend is built. Until then `/signup` offers the sample report and a link to ask
for an invite, and the header says "Get an invite" instead of "Sign up". The
backend's signup endpoint is unchanged.

Every page is served with security headers (`frontend/src/security-headers.ts`): a
Content-Security-Policy, `X-Content-Type-Options: nosniff`, a `Referrer-Policy`, a
`Permissions-Policy` that allows the microphone and camera only on this site, and no
framing (`frame-ancestors 'none'`). The policy lets pages call only the origin in
`NEXT_PUBLIC_API_URL`, and it is read at build time. Set it before `npm run build`,
or the deployed pages cannot reach the API.

`/sample` is a public sample report for a fictional candidate, Jordan Example:
five answers (strong, vague, wrong, corrected, deep). It needs no sign-in and
makes no request. Its data, `frontend/src/app/sample/sample-interview.json`, is
built by running the real evaluation, knowledge tracking, claim checks, scoring
and template summary on scripted analyses, with no model call:

```powershell
cd backend
.\.venv\Scripts\python.exe -m app.services.sample_interview
```

`tests/services/test_sample_interview.py` fails when the stored file no longer
matches a fresh run; rebuild it with the command above and review the diff.

When the app opens it calls `GET /api/v1/health`. If that takes more than about
3 seconds (a hosted backend waking from sleep), a banner says the server is
starting up; it disappears once the server answers. Slow steps (upload, the
first question, each answer, the assessment) show a message chosen by elapsed
time, never a made-up progress figure. A typed answer is kept in the tab's
sessionStorage, per interview and question, until the server accepts it, so a
reload doesn't lose it.

## Tests

```powershell
cd backend
pip install -r requirements-dev.txt   # runtime deps plus scikit-learn, for the offline ML tests
python -m pytest -q
```

```powershell
cd frontend
npm run typecheck
npm test
npm run build
```

The backend suite is deterministic: Gemini, Supabase Auth, and Supabase Storage
are mocked throughout. It also cannot reach them by accident:
`backend/tests/network_guard.py` blocks every external connection (sockets, DNS,
asyncio, and PostgreSQL, including libpq's `PGHOST`/`PGHOSTADDR`/`PGSERVICE`) for
the whole run. An attempt fails the test that made it -- even when the
application code swallows the error -- or, if no test owns it (module import,
other hooks, a thread that outlived its test), the collection or the whole
session. Loopback stays open, and real credentials in `.env` do not lift the
guard. `backend/pytest.ini` makes the guard (and the `app` package) importable
before any test loads, so it is active under both the default and
`--import-mode=importlib` import modes.

Two live tests are skipped unless you opt in. Each is marked
`@pytest.mark.allow_network(opt_in=...)`, and the opt-in must be set **in the
shell that starts pytest**: it is captured before the application loads
`backend/.env`, so putting `RUN_LIVE_LLM_TESTS` or `TEST_DATABASE_URL` in `.env`
never enables them. `RUN_LIVE_LLM_TESTS` must be exactly `1`; `TEST_DATABASE_URL`
must be a `postgresql` URL.

```powershell
# Live Gemini call
$env:RUN_LIVE_LLM_TESTS = "1"; python -m pytest tests/ai/test_llm.py
Remove-Item Env:RUN_LIVE_LLM_TESTS

# Persistence smoke test against a real PostgreSQL database.
# Use a disposable database -- never one holding real interview data.
$env:TEST_DATABASE_URL = "postgresql+psycopg2://..."; python -m pytest tests/db/test_persistence.py
Remove-Item Env:TEST_DATABASE_URL
```

## Offline ML foundation

`backend/app/ml` defines a training-data contract over the structured signals the
interview already produces, and `ai-lab/experiments/adaptive_interview` trains an
offline baseline predicting `InterviewDecision.difficulty_direction`:

```powershell
python ai-lab/experiments/adaptive_interview/train_baseline.py
```

This is research scaffolding, deliberately kept outside the product:

- No model runs in the interview path and no API response is derived from one.
  Difficulty is decided by the Interviewer Brain, exactly as before.
- The published metrics come from **synthetic** scenarios generated by
  `app/ml/synthetic.py`. They show the feature contract and training pipeline
  work end to end. They say nothing about real-world accuracy, which is
  currently unknown and unmeasured.
- Real interview turns become training data only via `--source consented`, which
  exports only turns whose candidate explicitly opted in (`app/ml/consent.py`).
  Consent defaults to off and is never inferred.

See `ai-lab/experiments/adaptive_interview/README.md` for the target, features,
and metrics.

## Known limitations

- **Latency.** Resume extraction and each interview turn are synchronous calls to
  Gemini. Extraction of a one-page resume typically takes tens of seconds, and
  longer when the model is under load. `GEMINI_TIMEOUT_SECONDS` bounds a single
  call, and transient upstream failures (`429`/`5xx`) are retried up to three
  times with backoff, but there is no background job queue: the client waits.
- **Video answers are transcribed, not watched.** The video flow extracts speech
  and runs it through the same pipeline. No emotion, engagement, or
  attentiveness signal is computed — `app/ai/video/provider.py` defines the
  extension point for that, and nothing implements it.
- **Rate limiting is per process.** `app/core/rate_limit.py` protects the
  credential endpoints within one worker. A multi-replica deployment must also
  rate-limit at the edge.
- **World-knowledge retrieval is not wired to a route.** The retrieval layer
  exists and is tested, and every pipeline entry point accepts retrieved
  knowledge, but no endpoint currently supplies any.
- **No interview history surface.** Results are reached by interview id; there is
  no "my past interviews" list.
