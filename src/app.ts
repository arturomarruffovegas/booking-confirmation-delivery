import express, { type ErrorRequestHandler, type Express } from 'express'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { JsonFile } from './storage.ts'
import { changeContact, deliverPending, parseContact, saveBooking, type Booking, type Confirmation, type Log } from './delivery.ts'
import { createGuest } from './guest.ts'

const root = join(import.meta.dirname, '..')

async function listen(app: Express, port: number) {
  const server = app.listen(port, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  return { url, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

type Options = { port?: number, dataDir?: string, generateCode?: () => string }

export async function start({ port = 3000, dataDir = join(root, 'data'), generateCode }: Options = {}) {
  await mkdir(dataDir, { recursive: true })
  const bookings = new JsonFile<Booking>(join(dataDir, 'bookings.json'))
  const inbox = new JsonFile<Confirmation>(join(dataDir, 'inbox.json'))
  // Files created on main predate explicit channels and contact revisions.
  if ((await bookings.read()).some(row => !row.revision)) {
    await bookings.update(rows => {
      for (const row of rows) {
        row.channel ??= 'email'
        row.revision ??= 1
      }
    })
  }
  if ((await inbox.read()).some(message => !message.channel)) {
    await inbox.update(messages => {
      for (const message of messages) message.channel ??= 'email'
    })
  }
  const events: { kind: string, message: string, reservationId?: string, time: number }[] = []
  const log: Log = (kind, message, reservationId) => {
    events.unshift({ kind, message, reservationId, time: Date.now() })
    if (events.length > 60) events.pop()
  }
  const guest = createGuest(bookings, inbox, log)
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '8kb' }))

  app.post('/bookings', async (req, res) => {
    const id = typeof req.body?.reservationId === 'string' ? req.body.reservationId.trim() : ''
    const contact = parseContact(req.body?.channel === undefined ? 'email' : req.body.channel, req.body?.guest)
    if (!id || id.length > 80 || !contact) {
      return res.status(400).json({ error: 'Provide an ID (1–80 characters) and a valid email address or international SMS number.' })
    }

    const result = await saveBooking(bookings, id, contact, generateCode)
    if (result === 'conflict') return res.status(409).json({ error: 'This booking exists. Use Change contact while it is pending.' })
    if (result === 'created') log('queued', `Booking saved. Confirmation queued for ${contact.guest}.`, id)
    else log('existing', 'Booking already exists. No new confirmation queued.', id)
    res.status(202).json({ reservationId: id })
  })

  app.patch('/bookings/:reservationId/contact', async (req, res) => {
    const contact = parseContact(req.body?.channel, req.body?.guest)
    if (!contact) return res.status(400).json({ error: 'Provide a channel and a matching email address or international SMS number.' })
    const id = req.params.reservationId
    const result = await changeContact(bookings, inbox, id, contact)
    if (result === 'missing') return res.status(404).json({ error: 'Booking not found.' })
    if (result === 'received') return res.status(409).json({ error: 'The guest already received this confirmation.' })
    if (result === 'changed') log('changed', `Contact changed to ${contact.guest}. Previous attempts are obsolete.`, id)
    res.status(204).end()
  })

  // The demo can see confirmation codes only through the guest's separate inbox.
  app.get('/demo/state', async (_req, res) => {
    const rows = await bookings.read()
    res.set('Cache-Control', 'no-store').json({
      ...guest.settings, events, inbox: await inbox.read(),
      bookings: rows.map(({ reservationId, guest, channel, attempts, delivered }) => ({ reservationId, guest, channel, attempts, delivered }))
    })
  })
  app.patch('/demo/guest', (req, res) => {
    const { online, dropNextAck } = req.body ?? {}
    if (typeof online === 'boolean') {
      guest.settings.online = online
      log('system', online ? 'Guest is online. Pending deliveries will retry.' : 'Guest is offline. Deliveries will retry.')
    }
    if (typeof dropNextAck === 'boolean') guest.settings.dropNextAck = dropNextAck
    res.status(204).end()
  })

  app.use(express.static(join(root, 'public')))
  app.get('/docs', (_req, res) => res.sendFile(join(root, 'public/docs.html')))
  app.get('/openapi.json', (_req, res) => res.sendFile(join(root, 'openapi.json')))
  app.get('/inter.woff2', (_req, res) => res.sendFile(join(root, 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')))
  for (const asset of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    app.get('/' + asset, (_req, res) => res.sendFile(join(root, 'node_modules/swagger-ui-dist', asset)))
  }

  app.get('/:code', async (req, res) => {
    const { code } = req.params
    if (!/^[a-z0-9]{5}$/.test(code)) return res.status(400).json({ error: 'Use five lowercase letters or digits.' })
    const match = (await bookings.read()).find(row => row.confirmationCode === code)
    if (!match) return res.status(404).json({ error: 'Booking not found.' })
    res.json({ reservationId: match.reservationId, guest: match.guest })
  })

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error.status === 413) return res.status(413).json({ error: 'Request body exceeds 8 KB.' })
    if (error.status === 400) return res.status(400).json({ error: 'Invalid request.' })
    console.error(error)
    res.status(500).json({ error: 'Booking storage is unavailable.' })
  }
  app.use(handleError)

  const receiver = await listen(guest.app, 0)
  const api = await listen(app, port).catch(async error => {
    await receiver.close()
    throw error
  })

  log('system', 'Delivery worker started. Guest simulator online.')
  // Keep a single pass in flight, even if an HTTP attempt takes longer than a tick.
  let active: Promise<void> | undefined
  const timer = setInterval(() => {
    if (active) return
    active = deliverPending(bookings, receiver.url + '/confirmations', log)
      .catch(error => console.error('Delivery pass failed', error))
      .finally(() => { active = undefined })
  }, 250)

  return {
    url: api.url,
    async close() {
      clearInterval(timer)
      await active
      await Promise.all([api.close(), receiver.close()])
    }
  }
}
