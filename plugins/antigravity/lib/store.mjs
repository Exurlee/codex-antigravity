import path from 'node:path'
import fs from 'node:fs'
import { Issue, need, digest, token, stamp } from './common.mjs'
import { initial } from './catalog.mjs'

export function topicKey(thread) {
  need(
    typeof thread === 'string' && /^[a-zA-Z0-9_.:-]{6,200}$/.test(thread),
    'THREAD',
    '本机 Codex 未提供可信会话编号。为避免串话，请在支持的本地 Codex 会话使用。'
  )
  return 't-' + digest(thread).slice(0, 36)
}
function existsProcess(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code !== 'ESRCH'
  }
}
export class Store {
  constructor(base) {
    this.dir = path.join(base, 'state')
  }
  file(key) {
    need(/^(?:t-[a-f0-9]{36}|prefs|g-[a-f0-9]{36})$/.test(key), 'STORE', '非法的状态编号。')
    return path.join(this.dir, key + '.json')
  }
  read(key) {
    const dest = this.file(key)
    try {
      const stat = fs.lstatSync(dest)
      need(
        stat.isFile() && !stat.isSymbolicLink() && stat.size <= 1_500_000,
        'STORE',
        '本地状态文件异常，未读取。'
      )
      const parsed = JSON.parse(fs.readFileSync(dest, 'utf8'))
      need(parsed.version === 1, 'STORE', '本地状态版本不受支持。')
      return parsed
    } catch (e) {
      if (e.code === 'ENOENT') return null
      if (e instanceof SyntaxError)
        throw new Issue('STORE', '本地状态不完整。为避免错误交接，暂不继续。')
      throw e
    }
  }
  prefs() {
    return this.read('prefs') || { version: 1, roles: initial(), seen: {} }
  }
  // The provider may have received a request before its MCP process exited.
  // Never send again without a decision, even if no result was recorded.
  recover(key) {
    const job = this.read(key)?.job
    if (!job || job.pid === process.pid) return
    if (
      !Number.isSafeInteger(job.pid) ||
      job.pid <= 0 ||
      job.pid > 2147483647 ||
      existsProcess(job.pid)
    )
      return
    this.edit(key, (s) => {
      if (s.job?.id !== job.id) return
      s.job = null
      s.interrupted = true
      s.sessions = {}
    })
  }
  setPref(fn) {
    return this.lock('prefs', () => {
      const obj = this.prefs()
      fn(obj)
      this.save('prefs', obj)
      return obj
    })
  }
  // Synchronous transactions only. The potentially slow provider call is outside the lock.
  lock(key, fn) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    need(!fs.lstatSync(this.dir).isSymbolicLink(), 'STORE', '拒绝通过链接写入状态。')
    const lock = this.file(key) + '.lock'
    let fd
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fd = fs.openSync(lock, 'wx', 0o600)
        break
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        try {
          const stat = fs.lstatSync(lock)
          if (stat.isFile() && !stat.isSymbolicLink() && Date.now() - stat.mtimeMs > 20000) {
            const pid = Number(fs.readFileSync(lock, 'utf8'))
            if (Number.isInteger(pid) && pid > 0 && !existsProcess(pid)) {
              fs.unlinkSync(lock)
              continue
            }
          }
        } catch (e) {
          if (e.code === 'ENOENT') continue
        }
        throw new Issue('BUSY', '当前议题正在保存。请稍后再查看。')
      }
    }
    need(fd !== undefined, 'BUSY', '状态正在更新。')
    try {
      fs.writeFileSync(fd, String(process.pid))
      const result = fn()
      if (result?.then) throw new Error('async transaction')
      return result
    } finally {
      fs.closeSync(fd)
      fs.unlinkSync(lock)
    }
  }
  save(key, record) {
    const dest = this.file(key),
      temp = dest + '.' + token(6) + '.tmp'
    const data = JSON.stringify({ ...record, version: 1, saved: stamp() })
    need(Buffer.byteLength(data) < 1_500_000, 'SIZE', '本地议题过长，请收束需要保留的内容。')
    try {
      fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx', flush: true })
      fs.renameSync(temp, dest)
    } finally {
      try {
        fs.unlinkSync(temp)
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      }
    }
  }
  edit(key, fn) {
    return this.lock(key, () => {
      const s = this.read(key)
      need(
        s && s.phase !== 'ended',
        'NO_TOPIC',
        '这个会话没有正在讨论的议题。明确启动 AntiGravity 后再继续。'
      )
      const result = fn(s)
      this.save(key, s)
      return result
    })
  }
}
