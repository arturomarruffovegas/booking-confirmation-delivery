import express from 'express'
import type { Booking, Confirmation, Log } from './delivery.ts'
import type { JsonFile } from './storage.ts'

export function createGuest(bookings: JsonFile<Booking>, inbox: JsonFile<Confirmation>, log: Log) {
  const app = express()
  const settings = { online: true, dropNextAck: false }

  app.post('/confirmations/:channel', express.json(), async (req, res) => {
    if (!settings.online) return res.status(503).end()
    const { reservationId, revision } = req.body
    const { channel } = req.params

    // Both simulated channels share a receipt ledger. No network calls inside this lock.
    const result = await bookings.exclusive(async () => {
      const booking = (await bookings.read()).find(b => b.reservationId === reservationId)
      if (!booking || booking.channel !== channel || booking.revision !== revision) return 'stale'

      return inbox.update(messages => {
        if (messages.some(m => m.reservationId === reservationId)) return 'duplicate'
        const { guest, channel, confirmationCode } = booking
        messages.push({ reservationId, guest, channel, confirmationCode })
        return 'received'
      })
    })

    if (result === 'stale') return res.status(409).end()
    if (result === 'received') log('received', `Guest received one ${channel === 'sms' ? 'SMS' : 'email'}.`, reservationId)
    else log('duplicate', 'Guest recognized a retry and skipped the duplicate.', reservationId)

    // The inbox entry is the durable guest acknowledgement. Its reply can still get lost.
    if (settings.dropNextAck) {
      settings.dropNextAck = false
      log('lost', 'Guest saved the receipt, but the reply was lost.', reservationId)
      res.destroy()
      return
    }
    res.status(204).end()
  })

  return { app, settings }
}
