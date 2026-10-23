#!/usr/bin/env node

/**
 * 从 CHANGELOG.md 抽取指定 tag（如 v0.2.0）对应的版本区块，
 * 写入 dist/release-notes.md，作为 GitHub Release 正文。
 *
 * 用法：node scripts/extract-release-notes.mjs [ref]
 *   ref 未提供时回退到 GITHUB_REF_NAME（tag 触发场景）。
 *
 * 抽取规则：
 *   - 锚点为 `## v<version> -` 行（version 已剥掉前导 v）
 *   - 区块从该锚点行开始，到下一个 `## v...` 一级标题前结束
 *   - 找不到对应区块时退出码 1，便于 CI 早失败
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { changelogPath, distDir, normalizeVersion, repoRoot } from './release-lib.mjs'

function resolveVersionTag(argv) {
  const explicit = argv[0]
  if (explicit) {
    return explicit.trim()
  }
  return (process.env.GITHUB_REF_NAME ?? '').trim()
}

function extractBlock(content, version) {
  const header = `## v${version} -`
  const startIndex = content.indexOf(header)
  if (startIndex === -1) {
    return null
  }

  // 从锚点行之后查找下一个版本区块标题
  const afterHeader = content.indexOf('\n', startIndex) + 1
  const tail = content.slice(afterHeader)
  const nextHeaderMatch = tail.match(/\n## v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? -/)

  const block = nextHeaderMatch
    ? tail.slice(0, nextHeaderMatch.index + 1)
    : tail

  return `${header}${content.slice(startIndex + header.length, afterHeader)}${block}`.trim()
}

function main() {
  const rawTag = resolveVersionTag(process.argv.slice(2))
  if (!rawTag) {
    console.error('error: 未指定 tag。用法：node scripts/extract-release-notes.mjs v0.2.0')
    process.exitCode = 1
    return
  }

  const version = normalizeVersion(rawTag)
  if (!fs.existsSync(changelogPath)) {
    console.error(`error: CHANGELOG 不存在：${changelogPath}`)
    process.exitCode = 1
    return
  }

  const content = fs.readFileSync(changelogPath, 'utf8')
  const block = extractBlock(content, version)
  if (!block) {
    console.error(`error: CHANGELOG 中未找到版本 v${version} 的区块`)
    process.exitCode = 1
    return
  }

  fs.mkdirSync(distDir, { recursive: true })
  const outPath = path.join(distDir, 'release-notes.md')
  fs.writeFileSync(outPath, `${block}\n`, 'utf8')

  console.log(`✅ 已写入 ${path.relative(repoRoot, outPath)}（v${version}）`)
}

try {
  main()
}
catch (error) {
  const message = error instanceof Error
    ? error.message
    : String(error)
  console.error(`提取 Release notes 失败：${message}`)
  process.exitCode = 1
}
