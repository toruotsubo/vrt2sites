import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, Platform } from 'electron-builder'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

const REQUIRED_APPX_ASSETS = [
  'StoreLogo.png',
  'Square44x44Logo.png',
  'Square150x150Logo.png',
  'Wide310x150Logo.png'
]

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) {
    return false
  }
  const content = fs.readFileSync(envPath, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIndex = line.indexOf('=')
    if (eqIndex <= 0) continue

    const key = line.slice(0, eqIndex).trim()
    let value = line.slice(eqIndex + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }

    // Do not overwrite environment variables already provided by the shell / CI
    if (!(key in process.env) || process.env[key] === '') {
      process.env[key] = value
    }
  }
  return true
}

function runNpmScript(scriptName) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const result = spawnSync(npmCmd, ['run', scriptName], {
    cwd: rootDir,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32'
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

async function main() {
  const envPath = path.join(rootDir, '.env')
  const envLoaded = loadDotEnv(envPath)

  const requiredVars = [
    'MS_STORE_IDENTITY_NAME',
    'MS_STORE_PUBLISHER',
    'MS_STORE_PUBLISHER_DISPLAY_NAME'
  ]
  const missing = requiredVars.filter((name) => !process.env[name]?.trim())

  if (missing.length > 0) {
    console.error('[package:store] Microsoft Store 用の環境変数が不足しています:')
    for (const name of missing) {
      console.error(`  - ${name}`)
    }
    if (!envLoaded) {
      console.error(
        '\n.env ファイルが見つかりません。.env.example を .env にコピーして値を設定してください。'
      )
    }
    process.exit(1)
  }

  // Warn if Store tile/logo PNGs are missing in build/appx/
  const appxAssetsDir = path.join(rootDir, 'build', 'appx')
  const missingAssets = REQUIRED_APPX_ASSETS.filter(
    (file) => !fs.existsSync(path.join(appxAssetsDir, file))
  )
  if (missingAssets.length > 0) {
    console.warn(
      '[package:store] 警告: build/appx/ に以下のストア用アイコンが不足しています（未配置の画像はデフォルトのサンプル画像になります）:'
    )
    for (const file of missingAssets) {
      console.warn(`  - build/appx/${file}`)
    }
  }

  runNpmScript('licenses')
  runNpmScript('build')

  const appxConfig = {
    identityName: process.env.MS_STORE_IDENTITY_NAME.trim(),
    publisher: process.env.MS_STORE_PUBLISHER.trim(),
    publisherDisplayName: process.env.MS_STORE_PUBLISHER_DISPLAY_NAME.trim()
  }

  if (process.env.MS_STORE_APPLICATION_ID?.trim()) {
    appxConfig.applicationId = process.env.MS_STORE_APPLICATION_ID.trim()
  }
  if (process.env.MS_STORE_DISPLAY_NAME?.trim()) {
    appxConfig.displayName = process.env.MS_STORE_DISPLAY_NAME.trim()
  }
  if (process.env.MS_STORE_BACKGROUND_COLOR?.trim()) {
    appxConfig.backgroundColor = process.env.MS_STORE_BACKGROUND_COLOR.trim()
  }

  await build({
    projectDir: rootDir,
    targets: Platform.WINDOWS.createTarget('appx'),
    config: {
      appx: appxConfig
    }
  })
}

main().catch((err) => {
  console.error('[package:store] ビルドに失敗しました:', err)
  process.exit(1)
})
