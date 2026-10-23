#!/usr/bin/env node

/**
 * 发布脚本共享逻辑。
 *
 * 被 `scripts/release.mjs`（本地构建 + npm 发布）与
 * `scripts/release-github.mjs`（GitHub Actions 发布）共同复用，
 * 确保两条发布链路的版本号、CHANGELOG、commit、tag、push 行为完全一致。
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { stdin, stdout } from 'node:process'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

export const scriptDir = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(scriptDir, '..')

export const packageJsonPath = path.join(repoRoot, 'package.json')
export const changelogPath = path.join(repoRoot, 'CHANGELOG.md')
export const distDir = path.join(repoRoot, 'dist')

const relativePackageJsonPath = path.relative(repoRoot, packageJsonPath).replaceAll(path.sep, '/')
const relativeChangelogPath = path.relative(repoRoot, changelogPath).replaceAll(path.sep, '/')

// Conventional Commits 类型 → 中文名 + 排序权重（数字越小越靠前）
export const typeGroups = [
  { type: 'feat', label: '✨ 新增', order: 1 },
  { type: 'fix', label: '🐛 修复', order: 2 },
  { type: 'perf', label: '⚡ 性能', order: 3 },
  { type: 'refactor', label: '♻️ 重构', order: 4 },
  { type: 'docs', label: '📚 文档', order: 5 },
  { type: 'test', label: '✅ 测试', order: 6 },
  { type: 'ci', label: '🔧 持续集成', order: 7 },
  { type: 'chore', label: '🔨 杂项', order: 8 },
]

// 提交信息校验 hook 会拒绝 release/merge/revert 等非业务类型；
// changelog 不会展示这些噪音提交。
export const ignoredHeaderPatterns = [
  /^chore\(release\):\s/i,
  /^merge\s+(?:pull\s+request|branch|remote)/i,
  /^revert\b/i,
]

export const allowedTypes = typeGroups.map(item => item.type)

export const NPM_REGISTRY = 'https://registry.npmjs.org'

export const REPO_BUILTIN = {
  slug: '171h/vite-plugin-dev-sourcemaps',
  actionsUrl: 'https://github.com/171h/vite-plugin-dev-sourcemaps/actions',
  releasesUrl: 'https://github.com/171h/vite-plugin-dev-sourcemaps/releases',
  npmUrl: 'https://www.npmjs.com/package/vite-plugin-dev-sourcemaps',
}

export function runGit(args, { capture = false, cwd = repoRoot } = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: [
      'ignore',
      capture ? 'pipe' : 'ignore',
      'pipe',
    ],
  })
}

export function runGitText(args) {
  return runGit(args, { capture: true }).trim()
}

export function getPackageJson() {
  return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
}

export function getCurrentVersion() {
  return getPackageJson().version
}

export function getLastTag() {
  return runGitText([
    'describe',
    '--tags',
    '--abbrev=0',
    'HEAD',
  ])
}

export function normalizeVersion(input) {
  const trimmed = input.trim()
  return trimmed.startsWith('v')
    ? trimmed.slice(1)
    : trimmed
}

export function isValidSemver(version) {
  return /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i.test(version)
}

function tagExists(tag) {
  try {
    runGit([
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/tags/${tag}`,
    ])
    return true
  }
  catch {
    return false
  }
}

function versionError(version, currentVersion) {
  if (!isValidSemver(version))
    return `版本号格式不正确，应为 x.y.z 或 x.y.z-prerelease（如 0.2.0、0.2.0-beta.1）。`

  if (version === currentVersion)
    return `新版本号与当前 package.json 版本号相同（${currentVersion}）。`

  if (tagExists(`v${version}`))
    return `tag v${version} 已存在。`

  return ''
}

export function createReadline() {
  return readline.createInterface({ input: stdin, output: stdout })
}

export function ask(rl, question) {
  return rl.question(question)
}

export async function promptVersion(rl, currentVersion, preset) {
  const presetVersion = (preset ?? process.env.RELEASE_VERSION ?? '').trim()

  if (presetVersion) {
    const version = normalizeVersion(presetVersion)
    const error = versionError(version, currentVersion)
    if (error)
      throw new Error(error)
    console.log(`使用指定版本号：${version}`)
    return { version, tag: `v${version}` }
  }

  while (true) {
    const raw = await ask(rl, `请输入发布版本号（格式 vx.x.x，例如 v0.2.0）：`)
    const version = normalizeVersion(raw)
    const error = versionError(version, currentVersion)

    if (error) {
      console.log(`❌ ${error}请重新输入。\n`)
      continue
    }

    return { version, tag: `v${version}` }
  }
}

// 解析 Conventional Commits 头部：type(scope): subject 或 type: subject
export function parseCommitHeader(header) {
  const match = header.match(/^([a-z]+)(?:\(([^)]+)\))?: (.+)$/i)
  if (!match) {
    return null
  }
  return {
    type: match[1].toLowerCase(),
    scope: match[2]?.trim() ?? '',
    subject: match[3].trim(),
  }
}

export function collectCommitsSinceLastTag(lastTag) {
  const range = lastTag
    ? `${lastTag}..HEAD`
    : 'HEAD'

  let raw = ''
  try {
    raw = runGitText([
      'log',
      range,
      '--no-merges',
      '--pretty=format:%H%x09%s',
    ])
  }
  catch {
    return []
  }

  if (!raw) {
    return []
  }

  const commits = []
  for (const line of raw.split('\n')) {
    if (!line) {
      continue
    }
    const [hash, subject] = line.split('\t')
    if (!hash || !subject) {
      continue
    }

    if (ignoredHeaderPatterns.some(pattern => pattern.test(subject))) {
      continue
    }

    const parsed = parseCommitHeader(subject)
    if (!parsed || !allowedTypes.includes(parsed.type)) {
      continue
    }

    commits.push({
      hash: hash.slice(0, 7),
      ...parsed,
      rawSubject: subject,
    })
  }
  return commits
}

export function groupCommitsByType(commits) {
  const grouped = new Map()
  for (const item of typeGroups) {
    grouped.set(item.type, [])
  }
  for (const commit of commits) {
    grouped.get(commit.type)?.push(commit)
  }
  return grouped
}

export function renderChangelogBlock(version, commits) {
  const today = new Date().toISOString().slice(0, 10)
  const lines = [`## v${version} - ${today}`, '']

  const grouped = groupCommitsByType(commits)
  const orderedGroups = typeGroups
    .slice()
    .sort((a, b) => a.order - b.order)

  let hasAny = false
  for (const item of orderedGroups) {
    const list = grouped.get(item.type) ?? []
    if (list.length === 0) {
      continue
    }
    hasAny = true
    lines.push(`### ${item.label}`)
    for (const commit of list) {
      const scope = commit.scope
        ? `**${commit.scope}**: `
        : ''
      lines.push(`- ${scope}${commit.subject} (${commit.hash})`)
    }
    lines.push('')
  }

  if (!hasAny) {
    lines.push('本次发布无符合 Conventional Commits 规范的可记录改动。', '')
  }

  return lines.join('\n')
}

export function generateChangelog(version, commits) {
  const newBlock = renderChangelogBlock(version, commits)
  const header = '# 变更日志\n\n本文件由 `pnpm release` 自动生成，请勿手动编辑条目顺序。\n'

  let previousContent = ''
  if (fs.existsSync(changelogPath)) {
    previousContent = fs.readFileSync(changelogPath, 'utf8').trimStart()
    // 如果旧文件已经包含我们的 header，去掉以避免重复
    if (previousContent.startsWith(header.trimStart())) {
      previousContent = previousContent.slice(header.trimStart().length).replace(/^\s+/, '')
    }
  }

  const content = previousContent
    ? `${header}\n${newBlock}\n${previousContent.trimEnd()}\n`
    : `${header}\n${newBlock}`

  fs.writeFileSync(changelogPath, content, 'utf8')
}

export function updateVersionFiles(version) {
  const pkg = getPackageJson()
  pkg.version = version
  fs.writeFileSync(packageJsonPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
}

export function backupReleaseFiles() {
  const originalPkg = fs.readFileSync(packageJsonPath, 'utf8')
  const changelogExisted = fs.existsSync(changelogPath)
  const originalChangelog = changelogExisted
    ? fs.readFileSync(changelogPath, 'utf8')
    : null

  return { originalPkg, changelogExisted, originalChangelog }
}

export function restoreReleaseFiles(backup) {
  fs.writeFileSync(packageJsonPath, backup.originalPkg, 'utf8')

  if (backup.changelogExisted) {
    fs.writeFileSync(changelogPath, backup.originalChangelog, 'utf8')
  }
  else if (fs.existsSync(changelogPath)) {
    fs.unlinkSync(changelogPath)
  }
}

export function gitCommitAndTag(version, tag) {
  // 只 add 与本次发布相关的文件，避免裹挟工作树里的其他未提交改动
  runGit(['add', relativePackageJsonPath, relativeChangelogPath])
  runGit(['commit', '-m', `chore(release): 发布 ${tag}`])
  runGit(['tag', tag])
}

export function gitPush(tag) {
  const branch = runGitText(['rev-parse', '--abbrev-ref', 'HEAD'])
  runGit(['push', 'origin', branch])
  runGit(['push', 'origin', tag])
}

export async function confirm(rl, message) {
  if (/^(?:1|true|yes)$/i.test((process.env.RELEASE_YES ?? '').trim())) {
    console.log(`${message} [y/N] y（RELEASE_YES）`)
    return true
  }

  const answer = (await ask(rl, `${message} [y/N] `)).trim().toLowerCase()
  return answer === 'y' || answer === 'yes'
}

/**
 * 收集发布所需上下文：当前版本、最近 tag、本次可记录提交。
 * 任一发布脚本首先调用。
 */
export function collectReleaseContext() {
  const currentVersion = getCurrentVersion()
  let lastTag = ''
  try {
    lastTag = getLastTag()
  }
  catch {
    lastTag = ''
  }
  const commits = collectCommitsSinceLastTag(lastTag)
  return { currentVersion, lastTag, commits }
}
