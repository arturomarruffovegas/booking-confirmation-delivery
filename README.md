# Booking confirmation delivery

This branch adds email, SMS and contact changes to the local simulator. No real messages are sent.

1. Email and SMS share one reservation ID and one confirmation code.
2. Changing a pending contact increments its revision and makes delivery due immediately.
3. Each attempt carries only the ID and revision. The simulator rejects stale attempts before revealing the code.
4. Contact changes and guest receipts use the same write queue, so only one can win the race.
5. The first saved receipt locks the destination. If its HTTP reply is lost, retries return 204 without a second message.

## HOW TO RUN

Use Node.js 24 and npm. From the `change-1` branch, run these commands in the project folder.

```sh
npm ci
npm start
```

Open the [demo](http://127.0.0.1:3000/). The API and simulator start together. Use a fresh reservation ID for each example.

| Try | Steps | What to look for |
| --- | --- | --- |
| Change email to SMS | Switch the guest **Offline**. Create an email booking. Under **Awaiting receipt**, select **Change contact**, choose **SMS**, save and switch back **Online**. | One SMS appears. Select **View booking** to see the new number. |
| Lose a reply | While online, enable **Drop next acknowledgement** and create a booking. | The log shows **Skipped** and then **Delivered**. The inbox keeps one copy. |
| Restart | Stop the server with Ctrl+C while a booking is pending. Run `npm start` again. | The guest starts online and delivery resumes. |

In [Swagger UI](http://127.0.0.1:3000/docs), try these requests in order. Keep the guest offline for the first two.

| Request | JSON body | Result |
| --- | --- | --- |
| `POST /bookings` | `{"reservationId":"R456","guest":"ana@example.com"}` | `202` with only the ID. Email is the default. |
| `PATCH /bookings/R456/contact` | `{"channel":"sms","guest":"+12025550123"}` | `204` with no body. Bring the guest online. |
| `GET /{code}` | Use the code from the guest inbox. | `200` with the ID and updated contact. |

Run `npm test` for eight integration tests, including an in-flight contact change. Run `npm run typecheck` to check TypeScript.

## ASSUMPTIONS

- The acknowledgement happens when the guest saves a receipt in `data/inbox.json`. A different contact after that gets `409` even if the worker is still waiting for the HTTP reply. A code the guest already saw cannot be recalled.
- The API and both simulated channels share one process, a single online switch and a file queue. [The worker](src/delivery.ts) sends a local HTTP request to the selected channel. [The guest](src/guest.ts) checks the current destination and saves the receipt under the same [lock](src/storage.ts) used for contact changes.
- A repeated POST with the current contact reuses the booking. A different contact gets `409`. A PATCH with the current contact is a no-op. SMS numbers use `+` and 8 to 15 digits. Records from `main` default to email.
- The booking, unique code and retry state persist together in `data/bookings.json`. Attempts time out after two seconds. Retries wait 2, 4, 8 and then 10 seconds indefinitely, assuming eventual recovery.

## NOT BUILT

Real providers, authentication, rate limits and multi-server coordination. Use synthetic data only. The demo exposes the inbox and rewrites whole JSON files. With real providers I would send a revocable link and verify the current contact before showing the code.

## AI LOG

I used OpenAI Codex for design, implementation, tests, UI, Swagger and documentation. Codex also ran the checks and exercised the contact change and lookup in a browser.

## TIME SPENT

About 22 minutes of recorded session time for the original submission. About 7 additional minutes for the branch implementation and initial checks, excluding the written defense and recording.
