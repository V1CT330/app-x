import http from "node:http";
import { pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import { randomUUID, timingSafeEqual, createHmac } from "node:crypto";
import { mkdir, readFile, rename, writeFile, stat, rm } from "node:fs/promises";
import { createWriteStream, createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import Busboy from "busboy";
import { inspectZipBuffer } from "./archive-inspector.mjs";
import { fetchPublicHtml, crawlPublicWebsite } from "./safe-website.mjs";
import { runConversionPipeline } from "./pipeline.mjs";
import { fetchPublicText } from "./safe-fetch.mjs";

const MODES = new Set(["website_url", "github", "source_upload", "api_docs", "combined"]);
const MAX_ARCHIVE = 100 * 1024 * 1024;
const MAX_JSON = 1024 * 1024;

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
function publicHttpsUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || host === "::1" || host.startsWith("fc") || host.startsWith("fd")) return false;
    return true;
  } catch { return false; }
}
function validPackageId(value) {
  return typeof value === "string" && value.length <= 180 &&
    /^(?![0-9])[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value);
}
function validateConfig(c, hasArchive) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return "Missing conversion configuration.";
  if (!MODES.has(c.mode)) return "Unsupported conversion mode.";
  if (typeof c.appName !== "string" || !c.appName.trim() || c.appName.length > 50) return "App name must be 1–50 characters.";
  if (!validPackageId(c.packageId)) return "Invalid Android package ID.";
  if (!["apk", "aab"].includes(c.outputFormat)) return "Output must be apk or aab.";
  if (!["Portrait", "Landscape", "Unspecified"].includes(c.orientation)) return "Invalid orientation.";
  if (typeof c.fullscreen !== "boolean") return "fullscreen must be a boolean.";
  if (typeof c.themeColor !== "string" || !/^#[0-9a-fA-F]{6}$/.test(c.themeColor)) return "Invalid theme color.";
  if (["website_url", "api_docs", "combined"].includes(c.mode) && !publicHttpsUrl(c.website)) return "A public HTTPS website URL is required.";
  if (c.mode === "github" || (c.mode === "combined" && !hasArchive)) {
    if (typeof c.repository !== "string" || !/^https:\/\/(www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(c.repository)) return "A valid GitHub repository URL is required.";
  }
  if (c.mode === "source_upload" && !hasArchive) return "A source ZIP archive is required.";
  if (c.mode === "api_docs" && !publicHttpsUrl(c.apiDocs)) return "A public HTTPS API documentation URL is required.";
  if (c.mode === "combined" && c.repository && !/^https:\/\/(www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(c.repository)) return "Combined mode repository URL must be a valid GitHub repository.";
  if (c.mode === "combined" && c.apiDocs && !publicHttpsUrl(c.apiDocs)) return "API documentation URL must use public HTTPS.";
  if (c.mode === "combined" && !hasArchive && !c.repository) return "Combined mode requires a repository or source ZIP.";
  if (typeof c.branch !== "string" || c.branch.length > 200) return "Invalid branch name.";
  return null;
}
function downloadSignature(payload, secret) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}
function makeDownloadToken(jobId, ownerId, secret) {
  const payload = Buffer.from(JSON.stringify({ jobId, ownerId, exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
  return payload + "." + downloadSignature(payload, secret);
}
function verifyDownloadToken(token, secret, jobId) {
  try {
    if (!secret || typeof token !== "string") return null;
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = Buffer.from(downloadSignature(payload, secret));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data.jobId !== jobId || !data.ownerId || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch { return null; }
}
async function verifySupabaseUser(accessToken) {
  const base = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!base || !anon) return null;
  try {
    const response = await fetch(new URL("/auth/v1/user", base), {
      headers: { apikey: anon, authorization: "Bearer " + accessToken },
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) return null;
    const user = await response.json();
    return typeof user.id === "string" ? { id: user.id } : null;
  } catch { return null; }
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON) throw Object.assign(new Error("JSON request exceeds 1 MB."), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }); }
}
async function readMultipart(req, jobDir) {
  await mkdir(jobDir, { recursive: true });
  return new Promise((resolve, reject) => {
    let configText = "";
    let archivePath = null;
    let archiveBytes = 0;
    let fileError = null;
    let fileTask = Promise.resolve();
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      err ? reject(err) : resolve(value);
    };
    let parser;
    try {
      parser = Busboy({ headers: req.headers, limits: { files: 1, fields: 1, parts: 2, fileSize: MAX_ARCHIVE, fieldSize: MAX_JSON } });
    } catch {
      finish(Object.assign(new Error("Expected multipart/form-data."), { statusCode: 400 }));
      return;
    }
    parser.on("field", (name, value) => {
      if (name === "config") configText = value;
    });
    parser.on("file", (name, stream, info) => {
      if (name !== "source" || !info.filename || !info.filename.toLowerCase().endsWith(".zip")) {
        fileError = Object.assign(new Error("Only a ZIP file in the source field is accepted."), { statusCode: 400 });
        stream.resume();
        return;
      }
      archivePath = path.join(jobDir, "source.zip");
      stream.on("limit", () => { fileError = Object.assign(new Error("Source archive exceeds 100 MB."), { statusCode: 413 }); });
      fileTask = pipeline(stream, createWriteStream(archivePath, { flags: "wx" })).catch(err => { fileError = err; });
    });
    parser.on("filesLimit", () => { fileError = Object.assign(new Error("Only one source archive is allowed."), { statusCode: 400 }); });
    parser.on("fieldsLimit", () => { fileError = Object.assign(new Error("Only one config field is allowed."), { statusCode: 400 }); });
    parser.on("error", err => finish(Object.assign(err, { statusCode: 400 })));
    parser.on("close", async () => {
      await fileTask;
      if (fileError) return finish(fileError);
      let config;
      try { config = JSON.parse(configText); }
      catch { return finish(Object.assign(new Error("Multipart request must include a valid config JSON field."), { statusCode: 400 })); }
      if (archivePath) {
        try { archiveBytes = (await stat(archivePath)).size; }
        catch { return finish(Object.assign(new Error("Source archive could not be stored."), { statusCode: 400 })); }
      }
      finish(null, { config, archivePath, archiveBytes });
    });
    req.pipe(parser);
  });
}
export function createAppServer({ dataDir = process.env.APPX_DATA_DIR || path.join(os.tmpdir(), "appx-conversion-data"), apiToken = process.env.APPX_API_TOKEN, websiteFetcher = fetchPublicHtml, robotsFetcher = fetchPublicText, enablePipeline = false } = {}) {
  let writeQueue = Promise.resolve();
  async function saveJob(job) {
    await mkdir(dataDir, { recursive: true });
    const file = path.join(dataDir, "jobs.json");
    writeQueue = writeQueue.then(async () => {
      let jobs = {};
      try { jobs = JSON.parse(await readFile(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
      jobs[job.id] = job;
      const temp = file + "." + randomUUID() + ".tmp";
      await writeFile(temp, JSON.stringify(jobs, null, 2), { mode: 0o600 });
      await rename(temp, file);
    });
    return writeQueue;
  }
  async function getJobs() {
    try { return JSON.parse(await readFile(path.join(dataDir, "jobs.json"), "utf8")); }
    catch { return {}; }
  }
  async function getJob(id) {
    const jobs = await getJobs();
    return jobs[id] || null;
  }
  async function updateJob(id, patch) {
    const current = await getJob(id);
    if (!current) throw new Error("Conversion job disappeared from storage.");
    const next = { ...current, ...patch };
    await saveJob(next);
    return next;
  }
  const pending = [];
  const userReservations = new Map();
  let totalReservations = 0;
  let workerRunning = false;
  async function pumpQueue() {
    if (!enablePipeline || workerRunning || pending.length === 0) return;
    workerRunning = true;
    const job = pending.shift();
    try { await runConversionPipeline({ job, dataDir, updateJob, websiteAnalysis: job.websiteAnalysis }); }
    finally { workerRunning = false; void pumpQueue(); }
  }
  function enqueueJob(job) { if (!pending.some(item => item.id === job.id)) { pending.push(job); void pumpQueue(); } }
  function releaseReservation(ownerId) {
    if (!ownerId) return;
    const count = userReservations.get(ownerId) || 0;
    if (count <= 1) userReservations.delete(ownerId); else userReservations.set(ownerId, count - 1);
    totalReservations = Math.max(0, totalReservations - 1);
  }
  async function resumePendingJobs() {
    if (!enablePipeline) return;
    try {
      const jobs = JSON.parse(await readFile(path.join(dataDir, "jobs.json"), "utf8"));
      for (const job of Object.values(jobs)) if (["queued", "analysing", "generating", "building"].includes(job.status)) enqueueJob(job);
    } catch {}
  }
  const server = http.createServer(async (req, res) => {
    let reservedOwner = null;
    try {
      if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true, service: "app-x-native-conversion", engine: "react-native-native" });
      const requestUrl = new URL(req.url, "http://localhost");
      const artifactPathMatch = req.method === "GET" && requestUrl.pathname.match(/^\/v1\/conversions\/([0-9a-f-]{36})\/artifact$/i);
      const downloadToken = artifactPathMatch ? verifyDownloadToken(requestUrl.searchParams.get("token"), process.env.APPX_DOWNLOAD_SECRET, artifactPathMatch[1]) : null;
      let principal = downloadToken ? { id: downloadToken.ownerId } : null;
      if (!principal) {
        const auth = req.headers.authorization || "";
        if (!apiToken && (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY)) {
          return json(res, 503, { error: "Configure Supabase user authentication or APPX_API_TOKEN before accepting requests." });
        }
        if (!auth.startsWith("Bearer ")) return json(res, 401, { error: "Authentication required." });
        const bearer = auth.slice(7);
        principal = apiToken && safeEqual(bearer, apiToken) ? { id: "service" } : await verifySupabaseUser(bearer);
        if (!principal) return json(res, 401, { error: "A valid signed-in user session is required." });
      }
      if (req.method === "POST" && req.url === "/v1/conversions") {
        const id = randomUUID();
        let config, archivePath = null, archiveBytes = 0, archiveAnalysis = null, websiteAnalysis = null;
        const type = String(req.headers["content-type"] || "");
        if (type.startsWith("multipart/form-data")) {
          try {
            const parsed = await readMultipart(req, path.join(dataDir, "sources", id));
            config = parsed.config; archivePath = parsed.archivePath; archiveBytes = parsed.archiveBytes;
          } catch (error) {
            await rm(path.join(dataDir, "sources", id), { recursive: true, force: true });
            throw error;
          }
        } else if (type.startsWith("application/json")) {
          config = await readJson(req);
        } else return json(res, 415, { error: "Use application/json or multipart/form-data." });
        if (archivePath) {
          try { archiveAnalysis = inspectZipBuffer(await readFile(archivePath)); }
          catch (error) {
            await rm(path.dirname(archivePath), { recursive: true, force: true });
            throw error;
          }
        }
        const problem = validateConfig(config, Boolean(archivePath));
        if (problem) {
          if (archivePath) await rm(path.dirname(archivePath), { recursive: true, force: true });
          return json(res, 400, { error: problem });
        }
        const existingJobs = Object.values(await getJobs());
        const activeForUser = existingJobs.filter(item => item.ownerId === principal.id && !["ready", "failed", "cancelled"].includes(item.status));
        const reservedForUser = userReservations.get(principal.id) || 0;
        if (activeForUser.length + reservedForUser >= 3 || pending.length + (workerRunning ? 1 : 0) + totalReservations >= 20) {
          if (archivePath) await rm(path.dirname(archivePath), { recursive: true, force: true });
          return json(res, 429, { error: "Conversion queue limit reached. Wait for an existing job to finish." });
        }
        userReservations.set(principal.id, reservedForUser + 1);
        totalReservations += 1;
        reservedOwner = principal.id;
        if (["website_url","api_docs","combined"].includes(config.mode)) {
          try {
            let robotsContent = "";
            try {
              const robots = await robotsFetcher(new URL("/robots.txt", config.website).toString(), { maxBytes: 256 * 1024 });
              robotsContent = robots.body || "";
            } catch (robotsError) {
              if (!/HTTP 404|HTTP 410/i.test(String(robotsError.message))) throw Object.assign(new Error("Could not safely read robots.txt; website crawling was stopped."), { statusCode: 403 });
            }
            websiteAnalysis = await crawlPublicWebsite(config.website, { fetcher: websiteFetcher, maxPages: 8, robotsContent });
            if (!websiteAnalysis.pageCount) throw Object.assign(new Error("The website has no crawlable public pages under its robots.txt rules."), { statusCode: 422 });
          } catch (error) {
            if (archivePath) await rm(path.dirname(archivePath), { recursive: true, force: true });
            throw error;
          }
        }
        const job = {
          id, ownerId: principal.id, engine: "react-native-native", mode: config.mode, appName: config.appName.trim(),
          packageId: config.packageId, outputFormat: config.outputFormat, status: enablePipeline ? "queued" : "received",
          createdAt: new Date().toISOString(), sourceArchive: archivePath ? "stored" : null,
          sourceBytes: archiveBytes, archiveAnalysis, websiteAnalysis, config, processing: "queued", progress: 0
        };
        await saveJob(job);
        releaseReservation(reservedOwner);
        reservedOwner = null;
        if (enablePipeline) enqueueJob(job);
        return json(res, 202, { accepted: true, engine: "react-native-native", buildId: id, status: enablePipeline ? "queued" : "received" });
      }
      const artifactMatch = artifactPathMatch;
      if (artifactMatch) {
        const job = await getJob(artifactMatch[1]);
        if (!job || (principal.id !== "service" && job.ownerId !== principal.id) || job.status !== "ready" || !job.artifactPath) return json(res, 404, { error: "A completed artifact is not available for this job." });
        const expectedDir = path.resolve(dataDir, "artifacts", job.id) + path.sep;
        const artifactPath = path.resolve(job.artifactPath);
        if (!artifactPath.startsWith(expectedDir)) return json(res, 500, { error: "Stored artifact path failed validation." });
        const info = await stat(artifactPath);
        res.writeHead(200, {
          "content-type": job.artifact?.mimeType || "application/octet-stream",
          "content-length": info.size,
          "content-disposition": 'attachment; filename="' + path.basename(job.artifact.fileName) + '"',
          "cache-control": "private, no-store"
        });
        createReadStream(artifactPath).pipe(res);
        return;
      }
      const downloadLinkMatch = req.method === "GET" && requestUrl.pathname.match(/^\/v1\/conversions\/([0-9a-f-]{36})\/download-link$/i);
      if (downloadLinkMatch) {
        const job = await getJob(downloadLinkMatch[1]);
        if (!job || (principal.id !== "service" && job.ownerId !== principal.id)) return json(res, 404, { error: "Conversion job not found." });
        if (job.status !== "ready" || !job.artifactPath) return json(res, 409, { error: "The Android artifact is not ready yet." });
        if (!process.env.APPX_DOWNLOAD_SECRET || !process.env.APPX_PUBLIC_BASE_URL) return json(res, 503, { error: "Secure artifact links are not configured." });
        const token = makeDownloadToken(job.id, job.ownerId, process.env.APPX_DOWNLOAD_SECRET);
        const base = process.env.APPX_PUBLIC_BASE_URL.replace(/\/$/, "");
        return json(res, 200, { url: base + "/v1/conversions/" + job.id + "/artifact?token=" + encodeURIComponent(token), expiresInSeconds: 600 });
      }
      const match = req.method === "GET" && req.url.match(/^\/v1\/conversions\/([0-9a-f-]{36})$/i);
      if (match) {
        const job = await getJob(match[1]);
        if (!job || (principal.id !== "service" && job.ownerId !== principal.id)) return json(res, 404, { error: "Conversion job not found." });
        const { config: _config, artifactPath: _artifactPath, ownerId: _ownerId, ...publicJob } = job;
        return json(res, 200, publicJob);
      }
      return json(res, 404, { error: "Route not found." });
    } catch (error) {
      releaseReservation(reservedOwner);
      if (!res.headersSent) json(res, error.statusCode || 500, { error: error.statusCode ? error.message : "Internal service error." });
      else res.destroy();
    }
  });
  server.resumePendingJobs = resumePendingJobs;
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createAppServer({ enablePipeline: process.env.APPX_ENABLE_WORKER !== "false" });
  const port = Number(process.env.PORT || 8787);
  server.listen(port, "0.0.0.0", () => process.stdout.write("App X native conversion intake listening on " + port + "\n"));
}
