import express from 'express'
import type { Confirmation, Log } from './delivery.ts'
import type { JsonFile } from './storage.ts'

export function createGuest(inbox: JsonFile<Confirmation>, log: Log) {
  const app = express()
  const settings = { online: true, dropNextAck: false }

  app.post('/confirmations', express.json(), async (req, res) => {
    if (!settings.online) return res.status(503).end()

    const { reservationId, guest, confirmationCode } = req.body
    const isNew = await inbox.update(messages => {
      if (messages.some(message => message.confirmationCode === confirmationCode)) return false
      messages.push({ reservationId, guest, confirmationCode })
      return true
    })
    if (isNew) log('received', 'Guest saved the confirmation in the inbox.', reservationId)
    else log('duplicate', 'Guest recognized a retry and skipped the duplicate.', reservationId)

    // Simulate losing the reply after a successful write, even on a healthy connection.
    if (settings.dropNextAck) {
      settings.dropNextAck = false
      log('lost', 'Guest saved the receipt, but the reply was lost.', reservationId)
      res.destroy()
      return
    }
    // Retries must also be acknowledged or the server will keep sending them.
    res.status(204).end()
  })

  return { app, settings }
}
