import { randomInt } from 'node:crypto'
import type { JsonFile } from './storage.ts'

export type Confirmation = { reservationId: string, guest: string, confirmationCode: string }
export type Booking = Confirmation & { attempts: number, delivered: boolean, nextAttemptAt: number }
export type Log = (kind: string, message: string, reservationId?: string) => void

export function randomCode() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('')
}

export function saveBooking(file: JsonFile<Booking>, reservationId: string, guest: string, generateCode = randomCode) {
  // Check and insert inside the same serialized update, including on concurrent POSTs.
  return file.update(rows => {
    const previous = rows.find(row => row.reservationId === reservationId)
    if (previous) return previous.guest === guest ? 'existing' : 'conflict'

    let confirmationCode = generateCode()
    while (rows.some(row => row.confirmationCode === confirmationCode)) confirmationCode = generateCode()
    rows.push({ reservationId, guest, confirmationCode, attempts: 0, delivered: false, nextAttemptAt: 0 })
    return 'created'
  })
}

export async function deliverPending(file: JsonFile<Booking>, guestUrl: string, log: Log) {
  for (const booking of await file.read()) {
    if (booking.delivered || booking.nextAttemptAt > Date.now()) continue
    const { reservationId, guest, confirmationCode } = booking
    let acknowledged = false
    try {
      const response = await fetch(guestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservationId, guest, confirmationCode }),
        signal: AbortSignal.timeout(2000),
        redirect: 'error'
      })
      acknowledged = response.status === 204
    } catch {
      // An interrupted connection cannot tell us whether the guest saved the message.
    }

    const delay = Math.min(2 ** (booking.attempts + 1), 10)
    await file.update(rows => {
      const current = rows.find(row => row.confirmationCode === confirmationCode)!
      current.attempts++
      current.delivered = acknowledged
      current.nextAttemptAt = acknowledged ? 0 : Date.now() + delay * 1000
    })
    if (acknowledged) log('ack', 'Acknowledgement received. Delivery complete.', reservationId)
    else log('retry', `No acknowledgement on attempt ${booking.attempts + 1}. Retrying in ${delay}s.`, reservationId)
  }
}
