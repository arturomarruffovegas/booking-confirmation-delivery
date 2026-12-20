import { start } from './app.ts'

const server = await start()
console.log('Booking demo  ' + server.url)
console.log('Swagger UI    ' + server.url + '/docs')

process.once('SIGINT', server.close)
process.once('SIGTERM', server.close)
