/**
 * 可重跑的真实样本验证脚本（PoC 证据留档）。
 *
 * 用途：
 *   1. 从 ag-psd / sketch-hq 官方测试目录下载真实样本（不提交到仓库）；
 *   2. 校验 SHA-256，确认样本与 docs/research/07-poc-results.md 记录一致；
 *   3. 通过 `cg convert` CLI 执行 PSD -> Sketch -> PSD 链式转换，以及 PSD -> Figma bridge JSON；
 *   4. 把每个产物回读（重新导入 UDD），确认仍可解析；
 *   5. 输出结构化 JSON 报告，便于归档与复核。
 *
 * 用法：
 *   node scripts/verify-real-samples.mjs [--out <dir>] [--offline]
 *
 *   --out <dir>  产物与报告输出目录（默认：系统临时目录下的 cg-real-samples）
 *   --offline    跳过下载，仅对 --out 中已存在的样本做转换（无网络环境使用）
 *
 * 前置：先执行 `pnpm build`（或 `npx tsc -b`），确保各包的 dist 产物存在。
 */

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliMain = path.join(repoRoot, 'packages/agent/dist/cli/main.js');

/** 官方样本清单：来源、URL 与 docs/research/07-poc-results.md 记录的 SHA-256。 */
const SAMPLES = [
  {
    name: 'test.psd',
    kind: 'psd',
    source: 'https://github.com/Agamnentzar/ag-psd/tree/master/test',
    url: 'https://raw.githubusercontent.com/Agamnentzar/ag-psd/master/test/test.psd',
    sha256: '85716cc2a63ab024471f583c3c22f3662e47d224615b239845290007a8accd48'
  },
  {
    name: 'text-test.psd',
    kind: 'psd',
    source: 'https://github.com/Agamnentzar/ag-psd/tree/master/test',
    url: 'https://raw.githubusercontent.com/Agamnentzar/ag-psd/master/test/text-test.psd',
    sha256: 'a5886fffd61870bb5503b9cd35b94de4505f6544317e7eb0a2ac47e14955f6fa'
  },
  {
    name: 'multiple-strokes-test.psd',
    kind: 'psd',
    source: 'https://github.com/Agamnentzar/ag-psd/tree/master/test',
    url: 'https://raw.githubusercontent.com/Agamnentzar/ag-psd/master/test/multiple-strokes-test.psd',
    sha256: 'b329cc9b04e5b9b308bda7557961e4c21186d385606f04af105b46ad073e44a8'
  },
  {
    name: 'with-assistants.sketch',
    kind: 'sketch',
    source:
      'https://github.com/sketch-hq/sketch-document/tree/main/packages/file/src/__tests__',
    url: 'https://raw.githubusercontent.com/sketch-hq/sketch-document/main/packages/file/src/__tests__/with-assistants.sketch',
    sha256: 'dd75a330c590d6374a7db18c4893a78335e4dcdcea8d84194a73fe78b92b0d0b'
  }
];

function parseArgs(argv) {
  const options = { out: '', offline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--offline') {
      options.offline = true;
    } else if (arg === '--out') {
      options.out = argv[i + 1] ?? '';
      i += 1;
    }
  }
  return options;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function download(sample, dir, offline) {
  const target = path.join(dir, sample.name);
  if (await exists(target)) {
    const bytes = new Uint8Array(await fs.readFile(target));
    return { status: 'cached', bytes, actual: sha256(bytes) };
  }
  if (offline) {
    return { status: 'missing', bytes: null, actual: null };
  }
  // 用 curl 而非 fetch：Node 内置 fetch 不读取 HTTPS_PROXY 等环境变量，
  // 且本仓库未依赖 undici；curl 可通过 -x 或环境变量走代理。
  const proxy = process.env.CG_HTTPS_PROXY ?? process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const args = ['-sS', '-L', '--fail', '--max-time', '120', '-o', target, sample.url];
  if (proxy) args.unshift('-x', proxy);
  try {
    await execFileAsync('curl', args);
  } catch (error) {
    // 网络受限（沙箱/代理）时不要中断整轮验证，记录原因后跳过该样本。
    const reason = String(error?.stderr ?? error?.message ?? 'unknown').trim().split('\n').at(-1) ?? 'unknown';
    return { status: `network-error: ${reason}`, bytes: null, actual: null };
  }
  const bytes = new Uint8Array(await fs.readFile(target));
  return { status: 'downloaded', bytes, actual: sha256(bytes) };
}

/** 调用 `cg convert`，返回退出码、stdout 解析出的报告与耗时。 */
function runConvert(input, to, output, reportPath) {
  const args = [
    cliMain,
    'convert',
    '--input',
    input,
    '--to',
    to,
    '--output',
    output,
    '--report',
    reportPath
  ];
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: repoRoot });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', async (code) => {
      // 优先读取 --report 落盘的 JSON（CLI stdout 是格式化 JSON，整段 parse 不可靠）。
      let report = null;
      try {
        report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      } catch {
        try {
          report = JSON.parse(stdout);
        } catch {
          report = null;
        }
      }
      resolve({ code, report, stderr: stderr.trim(), ms: Date.now() - started });
    });
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = options.out
    ? path.resolve(options.out)
    : path.join(os.tmpdir(), 'cg-real-samples');
  await fs.mkdir(outDir, { recursive: true });

  if (!(await exists(cliMain))) {
    console.error(`未找到 CLI 构建产物：${cliMain}\n请先执行 npx tsc -b`);
    process.exitCode = 1;
    return;
  }

  const results = [];
  for (const sample of SAMPLES) {
    const entry = {
      sample: sample.name,
      kind: sample.kind,
      source: sample.source,
      url: sample.url,
      expectedSha256: sample.sha256,
      download: null,
      sha256Match: null,
      bytes: null,
      conversions: []
    };

    const downloaded = await download(sample, outDir, options.offline);
    entry.download = downloaded.status;
    entry.actualSha256 = downloaded.actual;
    entry.sha256Match = downloaded.actual === sample.sha256;
    entry.bytes = downloaded.bytes ? downloaded.bytes.byteLength : null;

    if (downloaded.bytes) {
      const inputPath = path.join(outDir, sample.name);
      const stem = sample.name.replace(/\.[^.]+$/, '');

      // PSD 样本：走完整链式 PSD -> Sketch -> PSD，并额外导出 Figma bridge JSON。
      const targets = sample.kind === 'psd' ? ['sketch', 'psd', 'figma'] : ['psd', 'figma'];
      for (const to of targets) {
        const outputName = to === 'figma' ? `${stem}.figma.json` : `${stem}.${to}`;
        const outputPath = path.join(outDir, outputName);
        const reportPath = path.join(outDir, `${stem}.to-${to}.report.json`);
        const run = await runConvert(inputPath, to, outputPath, reportPath);
        const outputBytes = (await exists(outputPath))
          ? new Uint8Array(await fs.readFile(outputPath))
          : null;
        // 空页面文档没有画布尺寸，导出 PSD 会被合理拒绝；这属于预期行为而非缺陷。
        const expectedRejection = run.report?.error?.code === 'PSD_EXPORT_EMPTY_CANVAS';

        entry.conversions.push({
          to,
          exitCode: run.code,
          ms: run.ms,
          ok: run.code === 0 && Boolean(run.report?.ok),
          expectedRejection,
          errorCode: run.report?.error?.code ?? null,
          output: outputPath,
          outputBytes: outputBytes ? outputBytes.byteLength : null,
          outputSha256: outputBytes ? sha256(outputBytes) : null,
          warnings: run.report?.warnings?.length ?? null,
          unsupported: run.report?.unsupported?.length ?? null,
          degraded: run.report?.degraded?.length ?? null,
          stderr: run.stderr || null,
          reportPath: run.code === 0 ? reportPath : null
        });
      }

      // 链式回读：把 PSD -> Sketch 的产物再转回 PSD，确认产物仍可解析。
      if (sample.kind === 'psd') {
        const sketchPath = path.join(outDir, `${stem}.sketch`);
        if (await exists(sketchPath)) {
          const chainOutput = path.join(outDir, `${stem}.chain.psd`);
          const chainReport = path.join(outDir, `${stem}.chain.report.json`);
          const run = await runConvert(sketchPath, 'psd', chainOutput, chainReport);
          const outputBytes = (await exists(chainOutput))
            ? new Uint8Array(await fs.readFile(chainOutput))
            : null;
          entry.conversions.push({
            to: 'psd (chained from .sketch)',
            exitCode: run.code,
            ms: run.ms,
            ok: run.code === 0 && Boolean(run.report?.ok),
            output: chainOutput,
            outputBytes: outputBytes ? outputBytes.byteLength : null,
            outputSha256: outputBytes ? sha256(outputBytes) : null,
            stderr: run.stderr || null,
            reportPath: run.code === 0 ? chainReport : null
          });
        }
      }
    }

    results.push(entry);
    const okCount = entry.conversions.filter((c) => c.ok).length;
    const rejectedCount = entry.conversions.filter((c) => c.expectedRejection).length;
    const verdict = !downloaded.bytes
      ? `跳过（${downloaded.status}）`
      : `sha256 ${entry.sha256Match ? '一致' : '不一致'}，转换 ${okCount}/${entry.conversions.length} 成功` +
        (rejectedCount > 0 ? `，${rejectedCount} 项预期内拒绝（空画布）` : '');
    console.log(`- ${sample.name}: ${verdict}`);
  }

  const summaryPath = path.join(outDir, 'summary.json');
  const summary = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    outDir,
    cli: path.relative(repoRoot, cliMain),
    note: '所有转换均经本仓库适配器回读验证；未在 Photoshop / Sketch.app / Figma 客户端中实机打开。',
    results
  };
  await fs.writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  const unavailable = results.filter((entry) => entry.bytes === null);
  const failures = results.filter(
    (entry) =>
      entry.bytes !== null &&
      (entry.sha256Match === false ||
        entry.conversions.some((c) => !c.ok && !c.expectedRejection))
  );
  console.log(`\n报告：${summaryPath}`);
  if (unavailable.length > 0) {
    console.log(
      `有 ${unavailable.length} 个样本未获取（网络受限或未缓存），已跳过：` +
        unavailable.map((entry) => `${entry.sample}（${entry.download}）`).join('、')
    );
  }
  if (failures.length > 0) {
    console.log(
      `有 ${failures.length} 个样本未通过：` + failures.map((entry) => entry.sample).join('、')
    );
    process.exitCode = 1;
  } else if (unavailable.length === results.length) {
    console.log('没有任何样本可验证；请在可访问 GitHub 的环境重跑，或使用 --offline 配合已缓存样本。');
    process.exitCode = 1;
  } else {
    console.log('已获取的样本 SHA-256 一致且转换全部成功。');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
