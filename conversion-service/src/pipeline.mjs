import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { extractInspectedZip } from "./archive-inspector.mjs";
import { ingestPublicGithubRepository, summarizeSourceFiles } from "./github-ingest.mjs";
import { analyseApiDocumentation } from "./api-docs.mjs";
import { createNativeScreenModel, generateNativeProject } from "./native-generator.mjs";
import { buildNativeArtifact } from "./android-builder.mjs";
import { planNativeScreens } from "./ai-screen-planner.mjs";

function safeRelative(value) {
  const normalized = path.posix.normalize(String(value).replace(/\\/g, "/"));
  if (!normalized || normalized === "." || normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../") || normalized.split("/").includes("..")) {
    throw new Error("Unsafe source path.");
  }
  return normalized;
}
async function writeRepositoryFiles(files, destination) {
  for (const file of files) {
    const relative = safeRelative(file.path);
    const target = path.join(destination, ...relative.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content, { flag: "wx", mode: 0o600 });
  }
}
async function readSourceFiles(root, manifest) {
  const output = [];
  for (const entry of manifest.files) {
    if (!/\.(tsx?|jsx?|json|md|html|ya?ml|css)$/i.test(entry.path) || entry.sizeBytes > 512 * 1024) continue;
    try { output.push({ path: entry.path, content: await readFile(path.join(root, ...entry.path.split("/")), "utf8") }); } catch {}
  }
  return output;
}
function extractUiLabels(sourceFiles) {
  return sourceFiles.flatMap(file => {
    const matches = [...file.content.matchAll(/<(?:Text|Button|Pressable)[^>]*>\s*([^<{\n][^<\n]{1,100})<\//g)];
    return matches.map(match => String(match[1]).replace(/\s+/g, " ").trim()).filter(Boolean);
  }).slice(0, 40);
}
export async function runConversionPipeline({ job, dataDir, updateJob, websiteAnalysis, apiAnalyser = analyseApiDocumentation, githubIngest = ingestPublicGithubRepository, builder = buildNativeArtifact }) {
  const id = job.id;
  const work = path.join(dataDir, "workspaces", id);
  const source = path.join(work, "source");
  const project = path.join(work, "native-project");
  const artifactDir = path.join(dataDir, "artifacts", id);
  const stage = async (status, progress, message, extra = {}) => updateJob(id, { status, processing: status, progress, message, updatedAt: new Date().toISOString(), ...extra });
  try {
    await rm(work, { recursive: true, force: true });
    await rm(artifactDir, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    await stage("analysing", 10, "Inspecting source inputs.");
    let sourceFiles = [];
    let repositoryMeta = {};
    if (job.sourceArchive) {
      const zip = await readFile(path.join(dataDir, "sources", id, "source.zip"));
      const extracted = await extractInspectedZip(zip, path.join(source, "upload"));
      sourceFiles.push(...await readSourceFiles(path.join(source, "upload"), extracted));
      repositoryMeta = { fileCount: extracted.files.length, totalBytes: extracted.totalBytes, sourceType: "zip" };
    }
    if (["github", "combined"].includes(job.mode) && job.config.repository) {
      const repo = await githubIngest(job.config.repository, job.config.branch);
      await writeRepositoryFiles(repo.files, path.join(source, "github"));
      sourceFiles.push(...repo.files);
      repositoryMeta = { ...repositoryMeta, repository: repo.repository, description: repo.description, branch: repo.branch, commit: repo.commit, githubFileCount: repo.fileCount, githubBytes: repo.totalBytes, sourceType: job.sourceArchive ? "combined" : "github" };
    }
    const repositoryAnalysis = sourceFiles.length
      ? { ...summarizeSourceFiles(sourceFiles), ...repositoryMeta, uiLabels: extractUiLabels(sourceFiles) }
      : null;
    let apiAnalysis = null;
    if (job.config.apiDocs) apiAnalysis = await apiAnalyser(job.config.apiDocs);
    const fallbackModel = createNativeScreenModel({ config: job.config, websiteAnalysis, repositoryAnalysis, apiAnalysis });
    let planned;
    try { planned = await planNativeScreens(fallbackModel); }
    catch (error) { planned = { model: fallbackModel, aiUsed: false, reason: "AI provider unavailable: " + String(error.message || "request failed").slice(0, 180) }; }
    const model = planned.model;
    await stage("generating", 35, "Generating native React Native screens.", {
      aiUsed: planned.aiUsed, aiNote: planned.reason || null,
      analysis: {
        websitePages: websiteAnalysis?.pageCount || 0,
        repository: repositoryAnalysis ? { framework: repositoryAnalysis.framework, files: repositoryAnalysis.fileCount || repositoryAnalysis.githubFileCount || 0 } : null,
        api: apiAnalysis ? { title: apiAnalysis.title, operations: apiAnalysis.operationCount } : null
      }
    });
    await generateNativeProject(model, project);
    await writeFile(path.join(work, "analysis.json"), JSON.stringify({ model, repositoryAnalysis, apiAnalysis }, null, 2));
    await stage("building", 55, "Preparing isolated Android build.");
    const built = await builder({ projectDir: project, outputDir: artifactDir, outputFormat: job.outputFormat, jobId: id });
    await stage("ready", 100, "Native Android artifact compiled successfully.", {
      artifact: { fileName: built.fileName, sizeBytes: built.sizeBytes, mimeType: built.mimeType },
      artifactPath: built.path, completedAt: new Date().toISOString(), buildContainer: built.buildContainer,
      modelSummary: { screenCount: 1 + model.navigation.length, apiOperations: model.api.operations.length, sourceFramework: model.source.framework }
    });
  } catch (error) {
    await stage("failed", 100, error.message || "Conversion failed.", { failureCode: error.code || "CONVERSION_FAILED", failedAt: new Date().toISOString() });
  }
}
