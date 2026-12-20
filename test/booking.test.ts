import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from '../src/app.ts'

const booking = { reservationId: 'R123', guest: 'ana@example.com' }
const sms = { channel: 'sms', guest: '+12025550123' }
type State = {
  bookings: { attempts: number, delivered: boolean }[]
  inbox: { confirmationCode: string, guest: string, channel: string }[]
}

async function setup(t: TestContext, generateCode?: () => string) {
  const dataDir = await mkdtemp(join(tmpdir(), 'booking-'))
  const options = { port: 0, dataDir, generateCode }
  let app = await start(options)
  t.after(async () => {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  })

  function send(method: string, path: string, body: object) {
    return fetch(app.url + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
  }

  return {
    book: (body: object = booking) => send('POST', '/bookings', body),
    changeContact: (body: object, id = booking.reservationId) =>
      send('PATCH', '/bookings/' + encodeURIComponent(id) + '/contact', body),
    lookup: (code: string) => fetch(app.url + '/' + code),
    async setGuest(settings: object) {
      assert.equal((await send('PATCH', '/demo/guest', settings)).status, 204)
    },
    async restart() {
      await app.close()
      app = await start(options)
    },
    async waitFor(condition: (state: State) => boolean) {
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        const state = await (await fetch(app.url + '/demo/state')).json() as State
        if (condition(state)) return state
        await delay(50)
      }
      assert.fail('Timed out waiting for ' + condition)
    }
  }
}

test('only the guest receives the code, which resolves to the booking', async t => {
  const { book, waitFor, lookup } = await setup(t)
  const response = await book()
  assert.equal(response.status, 202)
  assert.deepEqual(await response.json(), { reservationId: 'R123' })
  const { inbox } = await waitFor(s => s.bookings[0].delivered)
  const code = inbox[0].confirmationCode
  assert.match(code, /^[a-z0-9]{5}$/)
  assert.deepEqual(await (await lookup(code)).json(), booking)
})

test('concurrent bookings survive a code collision and repeated submissions', async t => {
  const codes = ['aaaaa', 'aaaaa', 'bbbbb']
  const { book, waitFor } = await setup(t, () => codes.shift()!)
  const responses = await Promise.all([book(), book({ ...booking, reservationId: 'R124' })])
  assert.deepEqual(responses.map(r => r.status), [202, 202])
  assert.equal((await book()).status, 202)
  assert.equal((await book({ ...booking, guest: 'bob@example.com' })).status, 409)
  const { bookings, inbox } = await waitFor(s => s.inbox.length === 2)
  assert.equal(bookings.length, 2)
  assert.deepEqual(inbox.map(item => item.confirmationCode).sort(), ['aaaaa', 'bbbbb'])
})

test('pending delivery survives a restart while the guest is offline', async t => {
  const { setGuest, book, waitFor, restart } = await setup(t)
  await setGuest({ online: false })
  await book()
  const pending = await waitFor(s => s.bookings[0].attempts > 0)
  assert.equal(pending.inbox.length, 0)
  await restart()
  await setGuest({ online: true })
  const recovered = await waitFor(s => s.bookings[0].delivered)
  assert.equal(recovered.inbox.length, 1)
})

test('a lost acknowledgement causes a retry but only one inbox entry', async t => {
  const { setGuest, book, waitFor } = await setup(t)
  await setGuest({ dropNextAck: true })
  await book()
  const { bookings, inbox } = await waitFor(s => s.bookings[0].delivered)
  assert.ok(bookings[0].attempts >= 2)
  assert.equal(inbox.length, 1)
})

test('changing a pending email to SMS sends the original code only to the new number', async t => {
  const codes = ['a2b34', 'ccccc']
  const { book, setGuest, changeContact, waitFor, lookup } = await setup(t, () => codes.shift()!)
  await setGuest({ online: false })
  await book({ ...booking, channel: 'email' })
  await waitFor(s => s.bookings[0].attempts > 0)
  assert.equal((await changeContact(sms)).status, 204)
  await setGuest({ online: true })
  const { inbox } = await waitFor(s => s.bookings[0].delivered)
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].channel, 'sms')
  assert.equal(inbox[0].guest, sms.guest)
  assert.equal(inbox[0].confirmationCode, 'a2b34')
  assert.deepEqual(await (await lookup('a2b34')).json(), { ...booking, guest: sms.guest })
})

test('a saved SMS blocks rerouting even when the acknowledgement was lost', async t => {
  const { book, setGuest, changeContact, waitFor } = await setup(t)
  await setGuest({ dropNextAck: true })
  await book({ reservationId: booking.reservationId, ...sms })
  const pending = await waitFor(s => s.inbox.length === 1 && s.bookings[0].attempts > 0)
  assert.equal(pending.bookings[0].delivered, false)
  assert.equal((await changeContact({ channel: 'email', guest: booking.guest })).status, 409)
  const recovered = await waitFor(s => s.bookings[0].delivered)
  assert.ok(recovered.bookings[0].attempts >= 2)
  assert.deepEqual(recovered.inbox, pending.inbox)
  assert.equal(recovered.inbox[0].guest, sms.guest)
})

test('invalid contact details and unknown reservations are rejected', async t => {
  const { book, setGuest, changeContact } = await setup(t)
  assert.equal((await book({ ...booking, channel: 'sms' })).status, 400)
  assert.equal((await changeContact(sms, 'unknown')).status, 404)
  await setGuest({ online: false })
  await book()
  assert.equal((await changeContact({ guest: booking.guest })).status, 400)
  assert.equal((await changeContact({ channel: 'email', guest: sms.guest })).status, 400)
  assert.equal((await changeContact({ channel: 'sms', guest: '123' })).status, 400)
})

test('an email already in flight cannot expose the code or delay its replacement', async t => {
  const { book, changeContact, waitFor } = await setup(t)
  const send = globalThis.fetch
  let staleStatus: number | undefined
  // Switch to a different email after the worker reads the booking but before receipt.
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).endsWith('/confirmations/email') && staleStatus === undefined) {
      await changeContact({ channel: 'email', guest: 'new@example.com' })
      const oldAttempt = await send(...args)
      staleStatus = oldAttempt.status
      return oldAttempt
    }
    return send(...args)
  })
  await book()
  const { inbox, bookings } = await waitFor(s => s.bookings[0].delivered)
  assert.equal(staleStatus, 409)
  assert.equal(bookings[0].attempts, 1)
  assert.deepEqual(inbox.map(m => m.guest), ['new@example.com'])
})
