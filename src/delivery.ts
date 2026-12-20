import { randomInt } from 'node:crypto'
import type { JsonFile } from './storage.ts'

export type Contact = { channel: 'sms' | 'email', guest: string }
export type Confirmation = Contact & { reservationId: string, confirmationCode: string }
// delivered means the worker saw HTTP 204. The guest can have a receipt before that.
export type Booking = Confirmation & { revision: number, attempts: number, delivered: boolean, nextAttemptAt: number }
export type Log = (kind: string, message: string, reservationId?: string) => void

export function parseContact(channel: unknown, value: unknown): Contact | undefined {
  const guest = typeof value === 'string' ? value.trim() : ''
  if (channel === 'sms' && /^\+[1-9]\d{7,14}$/.test(guest)) return { channel, guest }
  if (channel === 'email' && guest.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guest)) return { channel, guest }
}

export function randomCode() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('')
}

export function saveBooking(file: JsonFile<Booking>, reservationId: string, contact: Contact, generateCode = randomCode) {
  return file.update(rows => {
    const previous = rows.find(row => row.reservationId === reservationId)
    if (previous) return previous.guest === contact.guest && previous.channel === contact.channel ? 'existing' : 'conflict'

    let confirmationCode = generateCode()
    while (rows.some(row => row.confirmationCode === confirmationCode)) confirmationCode = generateCode()
    rows.push({ reservationId, ...contact, confirmationCode, revision: 1, attempts: 0, delivered: false, nextAttemptAt: 0 })
    return 'created'
  })
}

export function changeContact(bookings: JsonFile<Booking>, inbox: JsonFile<Confirmation>, id: string, contact: Contact) {
  return bookings.update(async rows => {
    const row = rows.find(b => b.reservationId === id)
    if (!row) return 'missing'
    if (row.channel === contact.channel && row.guest === contact.guest) return 'unchanged'
    // The guest may already have accepted the code even if its HTTP reply was lost.
    if (row.delivered || (await inbox.read()).some(m => m.reservationId === id)) return 'received'

    Object.assign(row, contact)
    row.revision++
    row.attempts = 0
    row.nextAttemptAt = 0
    return 'changed'
  })
}

export async function deliverPending(file: JsonFile<Booking>, guestUrl: string, log: Log) {
  for (const booking of await file.read()) {
    if (booking.delivered || booking.nextAttemptAt > Date.now()) continue
    const { reservationId, channel, revision } = booking
    let acknowledged = false
    try {
      // Send a reference only. The simulator checks the revision before exposing any code.
      const response = await fetch(guestUrl + '/' + channel, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservationId, revision }),
        signal: AbortSignal.timeout(2000),
        redirect: 'error'
      })
      acknowledged = response.status === 204
    } catch {
      // A timeout or lost reply is not proof of failure. Retry with the same identity.
    }

    const delay = Math.min(2 ** (booking.attempts + 1), 10)
    const applied = await file.update(rows => {
      const current = rows.find(row => row.reservationId === reservationId)
      // A late reply must never acknowledge or postpone a replacement route.
      if (!current || current.revision !== revision) return false
      current.attempts++
      current.delivered = acknowledged
      current.nextAttemptAt = acknowledged ? 0 : Date.now() + delay * 1000
      return true
    })
    if (!applied) continue
    if (acknowledged) log('ack', 'Acknowledgement received. Delivery complete.', reservationId)
    else log('retry', `No acknowledgement on attempt ${booking.attempts + 1}. Retrying in ${delay}s.`, reservationId)
  }
}
