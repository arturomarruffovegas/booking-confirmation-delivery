const byId = id => document.getElementById(id)
const form = byId('booking')
const reservation = byId('reservation')
const labels = {
  system: 'System', queued: 'Queued', existing: 'Existing', received: 'Received',
  duplicate: 'Skipped', lost: 'Lost ACK', retry: 'Retry', ack: 'Delivered'
}

function element(tag, text) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function eventRow({ kind, message, reservationId, time }) {
  const row = document.createElement('li')
  row.className = 'event'
  const badge = element('b', labels[kind])
  badge.className = kind
  row.append(element('time', new Date(time).toTimeString().slice(0, 8)), badge)
  if (reservationId) row.append(element('code', reservationId))
  row.append(element('span', message))
  return row
}

function receipt({ guest, reservationId, confirmationCode }) {
  const row = document.createElement('div')
  row.className = 'receipt'
  const details = document.createElement('div')
  details.append(element('strong', reservationId), element('small', guest))
  const code = document.createElement('button')
  code.append(element('span', confirmationCode), element('small', 'View booking →'))
  code.title = 'Look up this booking'
  code.onclick = async () => {
    try {
      const response = await fetch('/' + confirmationCode)
      byId('request').textContent = `GET /${confirmationCode}  →  ${response.status}`
      byId('response').textContent = JSON.stringify(await response.json(), null, 2)
      byId('lookup').showModal()
    } catch {
      byId('error').textContent = 'Could not reach the booking server.'
    }
  }
  row.append(details, code)
  return row
}

let snapshot
function render(state) {
  const { online, dropNextAck, bookings, inbox, events } = state
  if (!snapshot && bookings.some(row => row.reservationId === reservation.value)) newId()
  byId('online').checked = online
  byId('onlineText').textContent = online ? 'Online' : 'Offline'
  byId('dropNextAck').checked = dropNextAck
  byId('emptyTitle').textContent = online ? 'Waiting for a confirmation' : 'Guest is offline'
  byId('emptyDetail').textContent = online ? 'The guest’s code will appear here.' : 'Go online to receive pending confirmations.'

  const delivered = bookings.filter(row => row.delivered).length
  byId('pending').textContent = (bookings.length - delivered) + ' pending'
  byId('delivered').textContent = delivered + ' delivered'
  byId('events').replaceChildren(...events.map(eventRow))

  if (JSON.stringify(snapshot?.inbox) !== JSON.stringify(inbox)) {
    byId('empty').hidden = inbox.length > 0
    byId('messages').hidden = !inbox.length
    byId('messages').replaceChildren(...inbox.slice().reverse().map(receipt))
    byId('messages').scrollTop = 0
  }
  snapshot = state
}

let sequence = 0
async function refresh() {
  const current = ++sequence
  const connection = byId('connection')
  try {
    const response = await fetch('/demo/state')
    if (!response.ok) throw new Error()
    const state = await response.json()
    if (current !== sequence) return
    if (JSON.stringify(snapshot) !== JSON.stringify(state)) render(state)
    if (connection.textContent !== 'Server online') connection.textContent = 'Server online'
    connection.classList.add('connected')
  } catch {
    if (connection.textContent !== 'Server unavailable') connection.textContent = 'Server unavailable'
    connection.classList.remove('connected')
  }
}

async function send(method, path, body) {
  byId('error').textContent = ''
  const response = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  if (!response.ok) throw new Error((await response.json()).error)
}

function newId() {
  reservation.value = 'R' + Math.floor(100000 + Math.random() * 900000)
}

byId('generate').onclick = newId
form.onsubmit = async event => {
  event.preventDefault()
  const button = form.querySelector('.primary')
  button.disabled = true
  try {
    await send('POST', '/bookings', { reservationId: reservation.value, guest: byId('guest').value })
    newId()
    await refresh()
  } catch (error) {
    byId('error').textContent = error.message
  } finally {
    button.disabled = false
  }
}

for (const control of [byId('online'), byId('dropNextAck')]) {
  control.onchange = async () => {
    control.disabled = true
    try {
      await send('PATCH', '/demo/guest', { [control.id]: control.checked })
    } catch (error) {
      control.checked = !control.checked
      byId('error').textContent = error.message
    } finally {
      await refresh()
      control.disabled = false
    }
  }
}
byId('explain').onclick = () => byId('guide').showModal()
for (const close of document.querySelectorAll('.close')) close.onclick = () => close.closest('dialog').close()
refresh()
setInterval(refresh, 750)
