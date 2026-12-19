import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { backgroundCommand, cleanEnvironment } from '../plugins/antigravity/lib/driver.mjs'

test('仅为插件启动的 AGY 禁用独立更新进程，不修改父环境', () => {
  const parent = Object.freeze({ Path: 'local', agy_cli_disable_auto_update: 'false' })
  const original = process.env.AGY_CLI_DISABLE_AUTO_UPDATE
  for (const env of [parent, {}, { AGY_CLI_DISABLE_AUTO_UPDATE: 'false' }]) {
    const child = cleanEnvironment(env)
    assert.equal(child.AGY_CLI_DISABLE_AUTO_UPDATE, 'true')
    assert.equal(Object.keys(child).filter(k => k.toUpperCase() === 'AGY_CLI_DISABLE_AUTO_UPDATE').length, 1)
  }
  assert.equal(parent.agy_cli_disable_auto_update, 'false')
  assert.equal(process.env.AGY_CLI_DISABLE_AUTO_UPDATE, original)
})

const cli = 'C:\\Local Tools\\agy.exe'
test('目录、额度、单次讨论和续接都经过同一后台启动入口，参数原样保留', () => {
  for (const args of [
    ['models'],
    ['usage', '--json'],
    ['--agent', 'agy-discussion', '--model', 'example-only'],
    ['--agent', 'agy-discussion', '--conversation', 'test-thread'],
  ]) {
    const command = backgroundCommand(cli, args, 'win32')
    assert.equal(basename(command.file), 'AgyBackground.exe')
    assert.deepEqual(command.args, [cli, ...args])
    assert.equal(command.options.windowsHide, true)
    assert.equal(command.options.shell, false)
    assert.equal(command.options.stdio, 'pipe')
  }
  const other = backgroundCommand('/opt/agy', ['models'], 'linux')
  assert.equal(other.file, '/opt/agy')
  assert.deepEqual(other.args, ['models'])
})

test('Windows 启动器为无控制台的 GUI 子系统程序，保留可审核源码', () => {
  const file = backgroundCommand(cli, ['models'], 'win32').file
  const data = readFileSync(file)
  assert.equal(data.toString('ascii', 0, 2), 'MZ')
  const pe = data.readUInt32LE(0x3c)
  assert.equal(data.readUInt32LE(pe), 0x4550)
  assert.equal(data.readUInt16LE(pe + 24 + 68), 2)
  const code = readFileSync(
    new URL('../plugins/antigravity/windows/AgyBackground.cs', import.meta.url),
    'utf8'
  )
  assert.ok(code.includes('si.showWindow = 0'))
  assert.ok(code.includes('NewConsole | Suspended'))
  assert.ok(code.includes('AssignProcessToJobObject(job, child.process)'))
})

test(
  '后台程序拒绝运行 Node 或任意非 AGY 命令，不会降级成可见的命令行',
  { skip: process.platform !== 'win32' },
  () => {
    const command = backgroundCommand(process.execPath, ['models'])
    const r = spawnSync(command.file, command.args, {
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
      timeout: 5000,
    })
    assert.equal(r.status, 125)
    assert.equal(r.stdout.length, 0)
    assert.equal(r.stderr.length, 0)
    const unsupported = spawnSync(command.file, [cli, 'unrelated'], {
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
      timeout: 5000,
    })
    assert.equal(unsupported.status, 125)
  }
)

test('安装和验证直接启动本机二进制，回归不再为每个文件单开进程', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const root = JSON.parse(read('../package.json'))
  assert.ok(root.scripts.test.endsWith('scripts/check-local.mjs'))
  assert.ok(!root.scripts.test.includes(' --test '))
  const config = read('../scripts/client-process.ps1')
  assert.match(config, /\.CreateNoWindow = \$true/)
  assert.match(config, /\.WindowStyle = \[System.Diagnostics.ProcessWindowStyle\]::Hidden/)
  assert.match(config, /\.UseShellExecute = \$false/)
  for (const file of ['../install.ps1', '../verify.ps1']) {
    const script = read(file)
    assert.match(script, /Invoke-AgyHiddenClient/)
    assert.doesNotMatch(script, /&\s+(?:node|codex|cmd)(?:\.exe)?\s/)
  }
})
