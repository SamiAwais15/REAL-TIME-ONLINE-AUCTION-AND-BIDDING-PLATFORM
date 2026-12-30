Online Bidding App
An online bidding application that allows sellers to list products for auction and buyers to place competitive bids. Users can browse available products, view current bids, and participate in auctions. The highest bidder wins when the auction ends.

## Run the tests

Install the server dependencies with `npm ci --prefix server`. Start a local MongoDB replica set on port 27854 and wait for a primary. To use another local replica set, set `TEST_MONGO_PORT` to its port in the terminal.

Run `npm test` from the project root or the server folder. The suite starts its own API and creates disposable databases. Allow one to two minutes. Keep MongoDB running until the test summary appears.
