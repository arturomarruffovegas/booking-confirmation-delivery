import { readFile, rename, writeFile } from 'node:fs/promises'

// One writer per file. Readers see either the old snapshot or its complete replacement.
export class JsonFile<T> {
  path: string
  private pending = Promise.resolve()

  constructor(path: string) {
    this.path = path
  }

  async read(): Promise<T[]> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  // A contact change and the guest's receipt must take turns on this same queue.
  exclusive<R>(work: () => Promise<R>): Promise<R> {
    const operation = this.pending.then(work)
    this.pending = operation.then(() => {}, () => {})
    return operation
  }

  update<R>(change: (rows: T[]) => R | Promise<R>): Promise<R> {
    return this.exclusive(async () => {
      const rows = await this.read()
      const result = await change(rows)
      const temporary = this.path + '.tmp'
      await writeFile(temporary, JSON.stringify(rows, null, 2), { flush: true })
      await rename(temporary, this.path)
      return result
    })
  }
}
