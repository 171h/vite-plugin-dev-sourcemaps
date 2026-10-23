#!/usr/bin/env node

/**
 * 提交信息校验：要求 Conventional Commits 格式，且标题与正文包含中文。
 *
 * 用法：
 *   node scripts/validate-commit-policy.mjs --file .git/COMMIT_EDITMSG
 *   node scripts/validate-commit-policy.mjs --message "fix: 修复 source map 端点"
 *   node scripts/validate-commit-policy.mjs --ref HEAD
 *   node scripts/validate-commit-policy.mjs --range HEAD~3..HEAD
 *   node scripts/validate-commit-policy.mjs --title "fix: 修复 source map 端点" --body "补充测试"
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'

const allowedTypes = [
  'feat',
  'fix',
  'perf',
  'refactor',
  'docs',
  'test',
  'ci',
  'chore',
]
const hanPattern = /\p{Script=Han}/u
const gitTrailerPattern = /^[A-Z0-9-]+:\s.+$/i

function hasHanText(value = '') {
  return hanPattern.test(value)
}

function normalizeMultiline(value = '') {
  return value.replace(/\r\n/g, '\n').trim()
}

function stripTrailingGitTrailers(value = '') {
  const lines = normalizeMultiline(value).split('\n')
  if (lines.length === 0) {
    return ''
  }

  let endIndex = lines.length
  let hasTrailer = false

  while (endIndex > 0) {
    let lineIndex = endIndex - 1

    while (lineIndex > 0 && /^[ \t].+$/.test(lines[lineIndex])) {
      lineIndex -= 1
    }

    const line = lines[lineIndex]

    if (gitTrailerPattern.test(line)) {
      hasTrailer = true
      endIndex = lineIndex
      continue
    }

    if (hasTrailer && !line.trim()) {
      endIndex = lineIndex
      continue
    }

    break
  }

  if (!hasTrailer) {
    return normalizeMultiline(value)
  }

  return lines.slice(0, endIndex).join('\n').trim()
}

function parseCommitMessage(message) {
  const normalized = normalizeMultiline(message)
  const [header = '', ...bodyLines] = normalized.split('\n')
  return {
    header: header.trim(),
    body: bodyLines.join('\n').trim(),
  }
}

function parseHeader(header) {
  const separatorIndex = header.indexOf(': ')
  if (separatorIndex <= 0) {
    return null
  }

  const prefix = header.slice(0, separatorIndex).trim()
  const subject = header.slice(separatorIndex + 2).trim()
  if (!prefix || !subject) {
    return null
  }

  const scopeStart = prefix.indexOf('(')
  if (scopeStart === -1) {
    return { type: prefix, scope: '', subject }
  }

  if (!prefix.endsWith(')')) {
    return null
  }

  const type = prefix.slice(0, scopeStart).trim()
  const scope = prefix.slice(scopeStart + 1, -1).trim()
  if (!type || !scope || scope.includes('(') || scope.includes(')')) {
    return null
  }

  return { type, scope, subject }
}

function validateHeader(header, label) {
  if (!header) {
    return [`${label}不能为空。`]
  }

  if (header.startsWith('Merge ')) {
    return []
  }

  const parsedHeader = parseHeader(header)
  if (!parsedHeader || !allowedTypes.includes(parsedHeader.type)) {
    return [`${label}必须符合 Conventional Commits 格式：type(scope): subject 或 type: subject。允许的 type：${allowedTypes.join('、')}。`]
  }

  if (!hasHanText(parsedHeader.subject)) {
    return [`${label}的 subject 必须包含中文，当前为：${parsedHeader.subject}`]
  }

  return []
}

function validateBody(body, label) {
  const normalizedBody = stripTrailingGitTrailers(body)
  if (!normalizedBody) {
    return []
  }

  if (!hasHanText(normalizedBody)) {
    return [`${label}存在内容时必须包含中文。`]
  }

  return []
}

function validateCommitMessage(message, label) {
  const { header, body } = parseCommitMessage(message)
  return [
    ...validateHeader(header, `${label}标题`),
    ...validateBody(body, `${label}正文`),
  ]
}

function readMessageFile(filePath) {
  return fs.readFileSync(filePath, 'utf8')
    .split('\n')
    .filter(line => !line.startsWith('#'))
    .join('\n')
}

function readGitMessage(ref) {
  return execFileSync('git', ['show', '-s', '--format=%B', ref], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function listGitRefs(range) {
  const output = execFileSync('git', ['rev-list', '--reverse', range], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

  return output
    ? output.split('\n').filter(Boolean)
    : []
}

function parseArgs(argv) {
  const options = {}

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    switch (arg) {
      case '--file':
      case '--message':
      case '--ref':
      case '--range':
      case '--title':
      case '--body':
        options[arg.slice(2)] = argv[index + 1] ?? ''
        index += 1
        break
      case '--help':
        options.help = true
        break
      default:
        throw new Error(`未知参数：${arg}`)
    }
  }

  return options
}

function printUsage() {
  console.log([
    '用法：',
    '  node scripts/validate-commit-policy.mjs --file .git/COMMIT_EDITMSG',
    '  node scripts/validate-commit-policy.mjs --message "fix: 修复提交文案门禁"',
    '  node scripts/validate-commit-policy.mjs --ref HEAD',
    '  node scripts/validate-commit-policy.mjs --range HEAD~3..HEAD',
    '  node scripts/validate-commit-policy.mjs --title "fix: 修复提交文案门禁" --body "补充测试"',
  ].join('\n'))
}

function main() {
  const options = parseArgs(process.argv.slice(2))

  if (options.help) {
    printUsage()
    return
  }

  let errors = []

  if (options.file) {
    errors = validateCommitMessage(readMessageFile(options.file), '提交')
  }
  else if (options.message) {
    errors = validateCommitMessage(options.message, '提交')
  }
  else if (options.ref) {
    errors = validateCommitMessage(readGitMessage(options.ref), `提交 ${options.ref}`)
  }
  else if (options.range) {
    errors = listGitRefs(options.range).flatMap(ref => validateCommitMessage(readGitMessage(ref), `提交 ${ref.slice(0, 7)}`))
  }
  else if (options.title || options.body) {
    errors = [
      ...validateHeader(options.title ?? '', 'PR 标题'),
      ...validateBody(options.body ?? '', 'PR 描述'),
    ]
  }
  else {
    printUsage()
    process.exitCode = 1
    return
  }

  if (errors.length === 0) {
    console.log('提交与 PR 文案校验通过。')
    return
  }

  console.error('提交与 PR 文案校验失败：')
  for (const error of errors) {
    console.error(`- ${error}`)
  }

  process.exitCode = 1
}

try {
  main()
}
catch (error) {
  const message = error instanceof Error
    ? error.message
    : String(error)
  console.error(`提交与 PR 文案校验失败：${message}`)
  process.exitCode = 1
}
