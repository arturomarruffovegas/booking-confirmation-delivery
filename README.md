# Booking confirmation delivery

The API saves a booking and sends its five-character code to a simulated guest over local HTTP. The server retries until the guest acknowledges receipt. The guest keeps one inbox entry per code.

## HOW TO RUN

Use **Node.js 24** and npm. Run both commands in the folder containing `package.json`.

```sh
npm ci
npm start
```

Open the [demo](http://127.0.0.1:3000/). The API and guest start together. Use a new reservation ID for each scenario.

| Scenario | Steps | Expected result |
| --- | --- | --- |
| Normal delivery | Select **Create booking**, then **View booking** in the guest inbox. | The code opens the saved booking details. |
| Offline guest | Switch the guest **Offline**, create a booking and wait for **Retry**. Switch back **Online**. | The next successful attempt delivers the pending code. |
| Lost reply | Enable **Drop next acknowledgement** and create a booking. | The log shows **Skipped**, then **Delivered** on retry. Only one message appears. |
| Restart | Stop the server with Ctrl+C while a delivery is pending. Run `npm start` again. | The guest starts online and pending deliveries resume. |

To try the API directly, open [Swagger UI](http://127.0.0.1:3000/docs). Execute `POST /bookings` with the sample JSON and a fresh ID. The `202` response contains only the reservation ID. Copy the code from the guest inbox into `GET /{code}` and select **Execute**.

Run `npm test` for four integration tests and `npm run typecheck` to check TypeScript.

## ASSUMPTIONS

- Repeating a reservation ID with the same guest reuses the booking. A different guest returns `409`.
- One process serializes file updates. It checks for code collisions and saves the booking with its pending status in `data/bookings.json`.
- One simulator handles all contacts. It saves each code once in `data/inbox.json` before replying with `204`. It also acknowledges duplicates.
- Each attempt times out after two seconds. Retries wait 2, 4, 8 and then 10 seconds indefinitely. Delivery depends on the guest and reply path eventually recovering.

## NOT BUILT

Real notifications, authentication, rate limiting and multi-server support. Use synthetic data only. The demo exposes the guest inbox and rewrites whole JSON files on updates.

## AI LOG

I used OpenAI Codex for design, implementation, tests, UI, Swagger and documentation. Codex ran the checks and verified the delivery and lookup flows in a browser.

## TIME SPENT

About 22 minutes of recorded session time, including design, implementation, verification and packaging.
