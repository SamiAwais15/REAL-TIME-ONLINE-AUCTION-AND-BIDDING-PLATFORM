# Chunks 5.3–6 verification

## Automated checks

Run these from the repository root after installing dependencies in `server` and `client`.

```sh
npm --prefix server test
npm --prefix client run lint
npm --prefix client run build
```

The integration tests need a local MongoDB replica set on `127.0.0.1:27854`. They run on temporary databases with random names and remove them afterward. The API uses a free port. Allow one to two minutes for account setup, two reminder scans and the closing scan. The concurrency test runs four competing scans and a repeat scan. It checks for one order on the sold auction and one closing event per listing.

To check all four modules without MongoDB, use `node --test server/test/dashboard.test.mjs server/test/marketplace.test.mjs server/test/inbox.test.mjs server/test/auctionResults.test.mjs`.

## Check the private contact exchange

Run the integration suite against a separate local replica set. Set `TEST_MONGO_PORT` to override the default port of 27854.

1. Buy a fixed-price item. In **Notifications**, open the purchase receipt and submit a phone number. Check that the seller sees a prompt with no number. The buyer can change the submitted number while waiting.
2. Submit the seller’s phone. Each account should receive a new **Contacts exchanged** notification with a clickable number for the other party. Reload and check that the contact is still there.
3. Repeat with a sold auction. Only the seller and winner should have contact forms. The losing bidder, guests and unrelated accounts should receive no contact details.

Numbers are specific to an order. The server checks their format (7–15 digits, optional leading plus) without verifying ownership. Both submissions complete the contact exchange. Payment and delivery are arranged separately. The listing stays sold while the exchange is pending.

## Check the dashboard and account settings

Sign in to a test account and open **My dashboard** beside **Sign out**. Summary totals cover the entire account. Each view displays up to eight records per page, including items older than the public marketplace's latest 50.

1. Publish listings and compare the status filters with the marketplace. Check that another user's listings are absent.
2. Bid twice on the same auction. **Active bids** groups those bids, while **Bid history** shows both. Outbid that account in a second profile and verify the first dashboard updates.
3. Check auction wins and fixed-price purchases separately. **Sales** includes both kinds of orders. The sales value is the sum of order prices in USD.
4. Open **Settings** to change the private display name. On a disposable account, sign in from two browser profiles and change the password. Both sessions should lose access. Sign back in with the new password and confirm that activity and the saved name remain.

The [dashboard Postman collection](Dashboard-6.postman_collection.json) uses the existing sign-in cookie. Set `dashboardBase` and `dashboardOrigin` if your ports differ. The final four requests expect HTTP 400. The missing-password check counts toward the limit of five change attempts per account in 15 minutes.

## Check live marketplace updates

Start the server and client as described below. From the repository root, run `node client/scripts/watch-marketplace.mjs` to monitor public events through Vite. The watcher defaults to `http://localhost:5173`. For a different client URL, set `MARKETPLACE_ORIGIN` to match your development origin.

1. Open separate profiles for the seller, a buyer and a guest. Publish a fixed-price test item. Without reloading, check for **Your listing**, **Buy Now** and **Sign in to buy** respectively.
2. Buy the item with the test buyer. All views should show **Sold**. Only the buyer and seller should see the new order and receipt in their own history.
3. Publish several items, including an auction. Check for one card per item, a countdown and live bid updates. The marketplace displays the latest 50 listings.
4. Disconnect the guest, sell another item and reconnect. Check that the card shows **Sold**. Sign out and switch accounts to check ownership, order history and the inbox.

The automated integration tests also submit an invalid listing, replay a purchase and race two buyers for the same product. A successful race creates one order, one public sale event and one private notification for each party.

## Verify the panel in a browser

1. Start `npm --prefix server run dev` and `npm --prefix client run dev` in separate terminals. Open [the marketplace](http://localhost:5173). The browser URL must match `APP_ORIGIN` in `server/.env`.
2. Use separate browser profiles for the seller and each bidder. Tabs in one profile share the session cookie. After login, look for **Private alerts connected**. A guest should see live prices without a notification panel.
3. Publish an auction ending in about four minutes. Open the marketplace in the bidder profiles after publishing. Place a bid, raise it from the same account, then bid from a second account. The seller receives three new-bid alerts. The first bidder receives two leading alerts and one outbid alert. The second bidder receives one leading alert.
4. The worker checks every ten seconds during the final five minutes. The seller and each participating bidder should receive one reminder. Refresh and verify that the reminder remains in each inbox.
5. Open a second tab for the same bidder. Use **Mark read** and **Mark unread**. Both unread counters should change together. Signing out and back in should preserve history and read status.
6. With over 20 notifications, use **Older**, **Newer** and **Latest**. The count covers every page. On the latest page, **Mark all as read** includes older pages and leaves later arrivals unread.

## Check live auction results

Publish two auctions starting at $100 with the same deadline a few minutes away. Open the marketplace after publishing. Have bidder A bid $100 and then $101 on **Vintage Watch**, followed by bidder B at $110. Leave **Antique Ring** without bids.

The countdown uses the MongoDB clock supplied with the listings and room snapshots. At zero the bid form disappears. **Bidding closed. Confirming result…** can remain visible until the next worker scan, normally within ten seconds. A fresh late bid should return HTTP 409.

| View | Expected result without refreshing |
| --- | --- |
| Marketplace, including guests | Sold · $110.00 · 3 bids for the watch and Ended without bids for the ring |
| Seller | Two result alerts and Sold and Unsold entries in My Orders |
| Bidder A | One final losing alert despite two bids and an Outbid entry |
| Bidder B | One winning alert and a Won entry at $110 |
| Uninvolved account | Public results only |

To check recovery, sign bidder A out before B bids. Sign A back in after settlement. The inbox should include both the outbid message and the final result. Check that the same messages appear after refreshing.

## Trigger a bid from Postman

Import [the test collection](notifications.postman_collection.json). Set `bidderEmail`, `bidderPassword`, `auctionId`, and `amountCents` in a local Postman environment. Use a test account and auction. The collection submits a real bid on the selected server.

Find the auction's `_id` in [the listings response](http://localhost:5000/api/listings). Enter an integer amount in cents. The first bid must meet the starting price, and subsequent bids must raise the price by at least 100 cents.

Keep the browser panels open. Run both requests in order with Postman's cookie jar enabled. The collection sends the configured `Origin`, signs in, and reuses the session cookie. A new bid returns `201` and triggers the same notifications as the browser. Replaying an accepted request ID with the same amount returns `200` without another broadcast.

## Verify inbox controls in Postman

Use the same cookie jar and host after signing in to a test account with notifications. Import the [inbox collection](Inbox-5.5.postman_collection.json). The first request reads the latest page. Running all five requests changes the account's read status across all pages through the newest ID from that first response.

## If Vite reports a connection error

Check [the API directly](http://127.0.0.1:5000/api/health) and [through Vite](http://localhost:5173/api/health). If the direct check fails, inspect the first error or restart in the server terminal. The development server uses `node --watch`, so saving backend source files can temporarily interrupt connections. When the API returns, open pages reconnect and resubscribe to prices.

MongoDB stores notifications by recipient and event ID. The worker can safely repeat a reminder scan after restart. The client reloads history on sign-in, reconnection and return to the tab.
