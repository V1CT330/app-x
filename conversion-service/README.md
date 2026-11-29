# App X Native Conversion Service

Node.js 22+ conversion API and asynchronous worker for App X. Generated output is a real Expo / React Native Android project; there is no WebView or browser-wrapper fallback.

## Implemented pipeline

1. Authenticates an App X user through Supabase Auth, or accepts a server-only bearer token for controlled administration.
2. Accepts one of five inputs: public website, public GitHub repository, ZIP source archive, website plus OpenAPI JSON, or combined inputs.
3. Reads the site's `robots.txt` policy and crawls up to eight permitted same-origin HTTPS pages. DNS answers and redirects are checked against non-public IP ranges; the selected IP is pinned for each HTTPS request. Per-page HTML is limited to 2 MB and requests time out.
4. Ingests at most 40 supported source files from a public GitHub repository, with per-file and aggregate limits. Private repositories are not supported.
5. Inspects ZIP metadata and extracts validated files with path, symlink, checksum, file-count and decompression limits. Uploaded project scripts are never executed.
6. Analyses JSON OpenAPI/Swagger documents and identifies public GET operations that can safely be called without authentication or path parameters.
7. Builds a typed native screen model. An optional OpenAI-compatible screen-planning endpoint can refine titles, navigation and structured native sections (headings, paragraphs, cards and lists); without provider credentials, deterministic analysis is used.
8. Generates a fixed-template React Native project, including native navigation, discovered images, content sections and safe public GET request controls.
9. Runs the generated project in a short-lived Android builder container with CPU, memory and process limits. The builder does not mount the Docker socket or receive the service's provider credentials.
10. Stores the resulting APK/AAB and serves owner-bound, ten-minute download links.

## Important conversion limits

This is a native reconstruction pipeline, not a pixel-perfect website compiler. A website crawl sees only publicly accessible pages and their server-rendered HTML. Client-only states, authenticated pages, hidden workflows, proprietary JavaScript behavior and undocumented APIs cannot be inferred reliably. GitHub/ZIP ingestion currently extracts framework, route and UI-label signals; it does not translate arbitrary source components line-for-line. OpenAPI support currently requires a JSON document. Only unauthenticated public GET operations without required path parameters are callable in the generated app; other operations are documented but not executed. AI planning is structured-data planning, not arbitrary AI-generated source code.

APK output is debug-signed for sideloading/testing. AAB output requires a server-side release keystore and passwords. Never place signing keys, AI provider keys or service tokens in the Android app.

## Local development

```sh
cd conversion-service
npm ci
APPX_API_TOKEN='local-admin-secret' APPX_ENABLE_WORKER=false APPX_DATA_DIR='./data' npm start
```

Run checks:

```sh
npm test
for file in src/*.mjs test/*.mjs; do node --check "$file"; done
```

## Production deployment requirements

The service needs a Linux host with Docker Engine, enough disk for the Android SDK image and generated builds, HTTPS reverse proxying, and a persistent data directory. The service container invokes the host Docker daemon to start isolated builder containers. The same absolute data path must be mounted into the service container and remain visible to the host Docker daemon, because generated workspaces are bind-mounted into builder containers.

Example deployment outline (replace every placeholder; do not commit secrets):

```sh
docker build -t appx-native-service -f conversion-service/Dockerfile conversion-service

sudo mkdir -p /srv/appx-data
sudo chown -R 1000:1000 /srv/appx-data

docker run -d --name appx-native-service --restart unless-stopped \
  -p 8787:8787 \
  --group-add "$(stat -c '%g' /var/run/docker.sock)" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /srv/appx-data:/srv/appx-data \
  -e PORT=8787 \
  -e APPX_DATA_DIR=/srv/appx-data \
  -e APPX_ENABLE_WORKER=true \
  -e APPX_PUBLIC_BASE_URL=https://YOUR-CONVERSION-HOST \
  -e APPX_DOWNLOAD_SECRET='LONG-RANDOM-SECRET' \
  -e SUPABASE_URL='https://YOUR-PROJECT.supabase.co' \
  -e SUPABASE_ANON_KEY='YOUR-PUBLIC-ANON-KEY' \
  appx-native-service
```

A Compose template is provided in `compose.yaml` with placeholders in `.env.example`:

```sh
cd conversion-service
cp .env.example .env
# Edit .env with the real Supabase project, public service URL and long random download secret.
sudo mkdir -p /srv/appx-data
sudo chown -R 1000:1000 /srv/appx-data
sed -i "s/^DOCKER_GID=.*/DOCKER_GID=$(stat -c '%g' /var/run/docker.sock)/" .env
docker compose up -d --build
```

The Compose port binds to localhost; terminate HTTPS at a reverse proxy and forward to port 8787. The host data directory is mounted at the identical absolute path inside the service container and is then bind-mounted into builder containers.

The Docker socket grants powerful control over the host Docker daemon. Use a dedicated conversion host, restrict access to the service, and do not share this socket with unrelated workloads. The Android builder is created on demand from `builder/Dockerfile`; its first build downloads the Android SDK and Gradle and can consume several gigabytes.

### Optional server-side features

- AI screen planning: set `APPX_AI_API_URL`, `APPX_AI_API_KEY` and `APPX_AI_MODEL` to an OpenAI-compatible chat-completions provider. Credentials remain server-side.
- AAB signing: set `APPX_ANDROID_KEYSTORE_BASE64`, `APPX_ANDROID_KEY_ALIAS`, `APPX_ANDROID_KEY_PASSWORD` and `APPX_ANDROID_STORE_PASSWORD`. Without all four, AAB jobs fail closed.
- Admin access: `APPX_API_TOKEN` is optional when Supabase Auth is configured. It is a server-only administrative bearer token and must never be embedded in App X.

### Native client build-time configuration

Set these variables in the Android app's build environment before creating a new client APK:

- `EXPO_PUBLIC_NATIVE_CONVERSION_API_URL=https://YOUR-CONVERSION-HOST/v1/conversions`
- `EXPO_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT.supabase.co`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY=YOUR-PUBLIC-ANON-KEY`

The App X sign-in screen uses Supabase email/password authentication. The service verifies the access token with Supabase Auth on every request. Supabase email confirmation and password policies remain controlled by the project configuration.

## API

- `GET /health` — public health check.
- `POST /v1/conversions` — create a job; JSON for URL/GitHub/API inputs and multipart for ZIP uploads.
- `GET /v1/conversions/{buildId}` — owner-authenticated job status and progress.
- `GET /v1/conversions/{buildId}/download-link` — create a short-lived owner-bound download URL.
- `GET /v1/conversions/{buildId}/artifact?token=...` — download the completed APK/AAB.

Job states: `queued`, `analysing`, `generating`, `building`, `ready`, `failed`.

## Persistence and operations

The current JSON job store is single-instance only. Do not run multiple service replicas against the same data directory. The queue processes one build at a time and resumes unfinished jobs after restart. Before horizontal scaling, replace JSON persistence with PostgreSQL and a durable queue. Configure host-level rate limits, backups, disk monitoring, retention and log redaction before public launch.
