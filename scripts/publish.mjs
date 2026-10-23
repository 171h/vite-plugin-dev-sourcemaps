#!/usr/bin/env node

/**
 * 本地发布到 npm（不修改版本号、不创建 commit/tag）。
 *
 * 用法：pnpm publish:npm [options]
 *
 * 与 `pnpm release` 的区别：
 *   - 本脚本只负责把当前 package.json 版本发布到 npm。
 *   - 版本号、CHANGELOG、commit、tag 由 `pnpm release` 负责。
 *
 * 默认发布到 https://registry.npmjs.org，不受本机 npm 镜像源影响。
 */

import { execSync } from 'node:child_process'
import process from 'node:process'

import {
  confirm,
  createReadline,
  getPackageJson,
  NPM_REGISTRY,
  repoRoot,
} from './release-lib.mjs'

const DEFAULT_REGISTRY = NPM_REGISTRY
const CHECK_SCRIPTS = [
  'lint',
  'typecheck',
  'test:run',
  'build',
  'check:package',
]

function printUsage() {
  console.log([
    '用法：pnpm publish:npm [options]',
    '',
    '选项：',
    '  --dry-run         预演发布，执行全部检查但不真正上传',
    '  --tag <tag>       发布到指定 dist-tag（默认 latest；预发布建议 next）',
    '  --access <access> public 或 restricted（默认 public）',
    '  --registry <url>  覆盖 npm registry（默认 https://registry.npmjs.org）',
    '  --skip-checks      跳过 lint/typecheck/test/build/publint',
    '  -y, --yes          跳过确认',
    '  -h, --help         显示帮助',
    '',
    '其余参数（--otp、--provenance、--force 等）会原样传给 pnpm publish。',
  ].join('\n'))
}

function parseArgs(argv) {
  const forwarded = []
  let skipChecks = false
  let yes = false
  let help = false

  for (const arg of argv) {
    if (arg === '--skip-checks') {
      skipChecks = true
    }
    else if (arg === '--yes' || arg === '-y') {
      yes = true
    }
    else if (arg === '--help' || arg === '-h') {
      help = true
    }
    else {
      forwarded.push(arg)
    }
  }

  return { forwarded, skipChecks, yes, help }
}

function quoteArg(arg) {
  if (/^[\w@./:=+-]+$/.test(arg))
    return arg

  if (process.platform === 'win32')
    return `"${arg.replace(/"/g, '""')}"`

  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function formatCommand(command, args) {
  return [command, ...args].map(quoteArg).join(' ')
}

function run(command, args) {
  execSync(formatCommand(command, args), {
    cwd: repoRoot,
    stdio: 'inherit',
  })
}

function capture(command, args) {
  return execSync(formatCommand(command, args), {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function hasOption(args, name) {
  return args.some(arg => arg === name || arg.startsWith(`${name}=`))
}

function getOption(args, name, fallback) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === name && args[index + 1])
      return args[index + 1]
    if (arg.startsWith(`${name}=`))
      return arg.slice(name.length + 1)
  }
  return fallback
}

function stripOption(args, name) {
  const result = []

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === name) {
      index += 1
      continue
    }
    if (arg.startsWith(`${name}=`))
      continue
    result.push(arg)
  }

  return result
}

function versionExists(name, version, registry) {
  try {
    const output = capture('pnpm', [
      'view',
      `${name}@${version}`,
      'version',
      '--registry',
      registry,
    ])
    return output.trim() === version
  }
  catch (error) {
    const stderr = String(error.stderr ?? '')
    // 包或版本不存在时 pnpm view 返回 404，属于可发布状态。
    if (stderr.includes('404') || stderr.includes('ERR_PNPM_FETCH_404'))
      return false

    throw new Error(`查询 npm 版本失败：${stderr.trim() || error.message}`)
  }
}

function checkLogin(registry) {
  try {
    const user = capture('pnpm', ['whoami', '--registry', registry]).trim()
    console.log(`npm 登录用户：${user}`)
    return true
  }
  catch (error) {
    const message = String(error.stderr ?? '').trim()
    console.error(`\n❌ 未登录 ${registry}`)
    console.error(`请先执行：pnpm login --registry ${registry}`)
    if (message)
      console.error(message)
    process.exitCode = 1
    return false
  }
}

async function main() {
  const { forwarded, skipChecks, yes, help } = parseArgs(process.argv.slice(2))

  if (help) {
    printUsage()
    return
  }

  const pkg = getPackageJson()
  const registry = getOption(forwarded, '--registry', process.env.NPM_REGISTRY || DEFAULT_REGISTRY)
  const tag = getOption(forwarded, '--tag', 'latest')
  const access = getOption(forwarded, '--access', 'public')
  const dryRun = hasOption(forwarded, '--dry-run')
  const force = hasOption(forwarded, '--force')

  // registry 统一由脚本注入，避免和用户参数重复。
  const publishArgs = stripOption(forwarded, '--registry')

  console.log('\n────────────────────────────────────────')
  console.log('📦 npm 本地发布')
  console.log('────────────────────────────────────────')
  console.log(`包名: ${pkg.name}`)
  console.log(`版本: ${pkg.version}`)
  console.log(`registry: ${registry}`)
  console.log(`dist-tag: ${tag}`)
  console.log(`access: ${access}`)
  console.log(`模式: ${dryRun ? 'dry-run（不上传）' : '正式发布'}`)
  console.log('────────────────────────────────────────\n')

  if (pkg.version.includes('-') && tag === 'latest')
    console.warn('⚠ 当前是预发布版本但使用 latest tag，建议追加 --tag next。\n')

  try {
    if (!dryRun && !force && versionExists(pkg.name, pkg.version, registry)) {
      console.error(`❌ ${pkg.name}@${pkg.version} 已存在于 ${registry}。`)
      console.error('请先更新版本号（pnpm release），或使用 --force 强制发布。')
      process.exitCode = 1
      return
    }
  }
  catch (error) {
    let message = String(error)
    if (error instanceof Error)
      message = error.message
    console.error(`\n❌ ${message}`)
    process.exitCode = 1
    return
  }

  if (!dryRun && !checkLogin(registry))
    return

  if (!skipChecks) {
    console.log('▶ 执行发布前检查 ...\n')
    try {
      for (const script of CHECK_SCRIPTS)
        run('pnpm', ['run', script])
    }
    catch {
      console.error('\n❌ 发布前检查失败，已取消发布。')
      process.exitCode = 1
      return
    }
  }
  else {
    console.log('⏭ 已跳过发布前检查。')
  }

  if (!yes && !dryRun) {
    const rl = createReadline()
    try {
      const confirmed = await confirm(rl, `确认将 ${pkg.name}@${pkg.version} 发布到 ${registry}？`)
      if (!confirmed) {
        console.log('已取消发布。')
        return
      }
    }
    finally {
      rl.close()
    }
  }

  const finalArgs = [
    'publish',
    '--no-git-checks',
    '--registry',
    registry,
    ...(hasOption(publishArgs, '--access')
      ? []
      : ['--access', access]),
    ...publishArgs,
  ]

  console.log(`\n▶ 执行 ${formatCommand('pnpm', finalArgs)} ...\n`)

  try {
    run('pnpm', finalArgs)
  }
  catch {
    console.error('\n❌ 发布失败。')
    console.error('可修复登录/权限/网络问题后重试：')
    console.error(`  ${formatCommand('pnpm', finalArgs)}`)
    process.exitCode = 1
    return
  }

  if (dryRun) {
    console.log('\n✅ dry-run 完成：未上传到 npm。')
    return
  }

  console.log(`\n✅ 发布成功：https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`)
}

main().catch((error) => {
  const message = error instanceof Error
    ? error.message
    : String(error)
  console.error(`\n❌ 发布失败：${message}`)
  process.exitCode = 1
})
